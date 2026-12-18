package main

import (
	"crypto/subtle"
	"errors"
	"net/http"
	"os"
	"sync"
	"time"

	auth "donetick.com/core/internal/auth"
	chModel "donetick.com/core/internal/chore/model"
	chRepo "donetick.com/core/internal/chore/repo"
	cModel "donetick.com/core/internal/circle/model"
	cRepo "donetick.com/core/internal/circle/repo"
	lModel "donetick.com/core/internal/label/model"
	lRepo "donetick.com/core/internal/label/repo"
	storageRepo "donetick.com/core/internal/storage/repo"
	uModel "donetick.com/core/internal/user/model"
	uRepo "donetick.com/core/internal/user/repo"
	"donetick.com/core/internal/utils"
	"donetick.com/core/logging"
	"github.com/gin-gonic/gin"
	"gorm.io/gorm"
)

const (
	nimiHostKeyHeader     = "X-Nimi-Host-Key"
	nimiReadyPrefix       = "__NIMI_DONETICK_READY__="
	nimiLocalUsername     = "household"
	nimiLocalDisplayName  = "Alex"
	nimiLocalEmail        = "alex@local.donetick"
	nimiPartnerUsername   = "household_partner"
	nimiPartnerName       = "Jordan"
	nimiPartnerEmail      = "jordan@local.donetick"
	nimiLocalHousehold    = "My Home"
)

var nimiLocalProvisionMu sync.Mutex

// nimiHostKeyMiddleware enforces that every HTTP request to the embedded Nimi
// companion carries the per-launch 256-bit host key injected by Electron.
func nimiHostKeyMiddleware(expectedKey string) gin.HandlerFunc {
	expectedBytes := []byte(expectedKey)

	return func(c *gin.Context) {
		provided := c.GetHeader(nimiHostKeyHeader)
		if len(provided) == 0 || subtle.ConstantTimeCompare([]byte(provided), expectedBytes) != 1 {
			c.AbortWithStatusJSON(http.StatusForbidden, gin.H{"error": "Forbidden"})
			return
		}
		c.Next()
	}
}

type nimiLocalHandler struct {
	userRepo     *uRepo.UserRepository
	circleRepo   *cRepo.CircleRepository
	choreRepo    *chRepo.ChoreRepository
	labelRepo    *lRepo.LabelRepository
	storageRepo  *storageRepo.StorageRepository
	tokenService *auth.TokenService
}

func newNimiLocalHandler(
	userRepo *uRepo.UserRepository,
	circleRepo *cRepo.CircleRepository,
	choreRepo *chRepo.ChoreRepository,
	labelRepo *lRepo.LabelRepository,
	storageRepo *storageRepo.StorageRepository,
	tokenService *auth.TokenService,
) *nimiLocalHandler {
	return &nimiLocalHandler{
		userRepo:     userRepo,
		circleRepo:   circleRepo,
		choreRepo:    choreRepo,
		labelRepo:    labelRepo,
		storageRepo:  storageRepo,
		tokenService: tokenService,
	}
}

func registerNimiLocalRoutes(router *gin.Engine, h *nimiLocalHandler) {
	if os.Getenv("DONETICK_NIMI_HOST_KEY") == "" {
		return
	}
	router.POST("/api/v1/nimi/local-session", h.handleLocalSession)
}

func (h *nimiLocalHandler) handleLocalSession(c *gin.Context) {
	var req struct {
		Timezone string `json:"timezone"`
	}
	_ = c.ShouldBindJSON(&req)

	tz := "UTC"
	if req.Timezone != "" && utils.IsValidTimezone(req.Timezone) {
		tz = req.Timezone
	}

	userDetails, err := h.ensureLocalHousehold(c, tz)
	if err != nil {
		logging.FromContext(c).Errorw("[nimi.local-session] failed to provision local household", "error", err)
		c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to initialize local household"})
		return
	}

	tokenResp, err := h.tokenService.GenerateTokens(c.Request.Context(), userDetails)
	if err != nil {
		logging.FromContext(c).Errorw("[nimi.local-session] failed to generate tokens", "error", err)
		c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to generate local session token"})
		return
	}

	c.JSON(http.StatusOK, tokenResp)
}

func (h *nimiLocalHandler) ensureLocalHousehold(c *gin.Context, timezone string) (*uModel.UserDetails, error) {
	nimiLocalProvisionMu.Lock()
	defer nimiLocalProvisionMu.Unlock()

	ctx := c.Request.Context()

	existing, err := h.userRepo.GetUserByUsername(ctx, nimiLocalUsername)
	if err == nil && existing != nil {
		if existing.Timezone == "" && timezone != "" {
			existing.Timezone = timezone
			_ = h.userRepo.UpdateUser(ctx, &existing.User)
		}
		return existing, nil
	}
	if err != nil && !errors.Is(err, gorm.ErrRecordNotFound) {
		return nil, err
	}

	now := time.Now().UTC()

	adminPass, err := auth.EncodePassword(auth.GenerateRandomPassword(24))
	if err != nil {
		return nil, err
	}
	adminUser, err := h.userRepo.CreateUser(ctx, &uModel.User{
		Username:    nimiLocalUsername,
		DisplayName: nimiLocalDisplayName,
		Email:       nimiLocalEmail,
		Password:    adminPass,
		Timezone:    timezone,
		Provider:    uModel.AuthProviderDonetick,
		UserType:    uModel.UserTypeParent,
		CreatedAt:   now,
		UpdatedAt:   now,
	})
	if err != nil {
		return nil, err
	}

	householdCircle, err := h.circleRepo.CreateCircle(ctx, &cModel.Circle{
		Name:       nimiLocalHousehold,
		CreatedAt:  now,
		UpdatedAt:  now,
		InviteCode: utils.GenerateInviteCode(c),
	})
	if err != nil {
		return nil, err
	}

	if err := h.circleRepo.AddUserToCircle(ctx, &cModel.UserCircle{
		UserID:    adminUser.ID,
		CircleID:  householdCircle.ID,
		Role:      cModel.UserRoleAdmin,
		IsActive:  true,
		CreatedAt: now,
		UpdatedAt: now,
	}); err != nil {
		return nil, err
	}

	adminUser.CircleID = householdCircle.ID
	if err := h.userRepo.UpdateUser(ctx, adminUser); err != nil {
		return nil, err
	}
	_ = h.storageRepo.CreateStorageUsage(ctx, adminUser.ID, householdCircle.ID)

	// Add a second household member so fair family rotation works out of the box.
	assigneeIDs := []int{adminUser.ID}
	partnerID := adminUser.ID
	partnerPass, err := auth.EncodePassword(auth.GenerateRandomPassword(24))
	if err == nil {
		partnerUser, partnerErr := h.userRepo.CreateUser(ctx, &uModel.User{
			Username:    nimiPartnerUsername,
			DisplayName: nimiPartnerName,
			Email:       nimiPartnerEmail,
			Password:    partnerPass,
			Timezone:    timezone,
			CircleID:    householdCircle.ID,
			Provider:    uModel.AuthProviderDonetick,
			UserType:    uModel.UserTypeParent,
			CreatedAt:   now,
			UpdatedAt:   now,
		})
		if partnerErr == nil && partnerUser != nil {
			if addErr := h.circleRepo.AddUserToCircle(ctx, &cModel.UserCircle{
				UserID:    partnerUser.ID,
				CircleID:  householdCircle.ID,
				Role:      cModel.UserRoleMember,
				IsActive:  true,
				CreatedAt: now,
				UpdatedAt: now,
			}); addErr == nil {
				_ = h.storageRepo.CreateStorageUsage(ctx, partnerUser.ID, householdCircle.ID)
				assigneeIDs = append(assigneeIDs, partnerUser.ID)
				partnerID = partnerUser.ID
			}
		}
	}

	// Seed shared household labels once on first household creation.
	circleID := householdCircle.ID
	starterLabels := []*lModel.Label{
		{Name: "Home Maintenance", Color: "#0ea5e9", CircleID: &circleID, IsShared: true, CreatedBy: adminUser.ID},
		{Name: "Kitchen", Color: "#f59e0b", CircleID: &circleID, IsShared: true, CreatedBy: adminUser.ID},
		{Name: "Cleaning", Color: "#10b981", CircleID: &circleID, IsShared: true, CreatedBy: adminUser.ID},
		{Name: "Weekly", Color: "#8b5cf6", CircleID: &circleID, IsShared: true, CreatedBy: adminUser.ID},
	}
	labelByName := make(map[string]int, len(starterLabels))
	if err := h.labelRepo.CreateLabels(ctx, starterLabels); err == nil {
		for _, lbl := range starterLabels {
			labelByName[lbl.Name] = lbl.ID
		}
	}

	// Seed starter recurring chores once so the dashboard is immediately useful.
	h.seedStarterChores(c, householdCircle.ID, adminUser.ID, partnerID, assigneeIDs, timezone, labelByName)

	return h.userRepo.GetUserByUsername(ctx, nimiLocalUsername)
}

func (h *nimiLocalHandler) seedStarterChores(
	c *gin.Context,
	circleID int,
	adminID int,
	partnerID int,
	assigneeIDs []int,
	timezone string,
	labelByName map[string]int,
) {
	ctx := c.Request.Context()
	now := time.Now().UTC()
	todayMorning := time.Date(now.Year(), now.Month(), now.Day(), 17, 0, 0, 0, time.UTC)

	strPtr := func(s string) *string { return &s }
	intPtr := func(n int) *int { return &n }
	timePtr := func(t time.Time) *time.Time { return &t }
	daysUnit := "days"

	type starterSpec struct {
		name        string
		description string
		freqType    chModel.FrequencyType
		frequency   int
		freqMeta    *chModel.FrequencyMetadata
		dueDate     time.Time
		assignedTo  int
		strategy    chModel.AssignmentStrategy
		priority    int
		points      int
		labels      []string
	}

	specs := []starterSpec{
		{
			name:        "Take out trash & recycling",
			description: "Empty kitchen bins and roll curbside bins out before pickup.",
			freqType:    chModel.FrequencyTypeWeekly,
			frequency:   1,
			freqMeta:    &chModel.FrequencyMetadata{Timezone: timezone},
			dueDate:     todayMorning,
			assignedTo:  adminID,
			strategy:    chModel.AssignmentStrategyRoundRobin,
			priority:    chModel.PriorityHigh,
			points:      15,
			labels:      []string{"Cleaning", "Weekly"},
		},
		{
			name:        "Wipe kitchen counters & sink",
			description: "Clear drying rack, wipe stove and countertops, and rinse sink strainer.",
			freqType:    chModel.FrequencyTypeDaily,
			frequency:   1,
			freqMeta:    &chModel.FrequencyMetadata{Timezone: timezone},
			dueDate:     todayMorning.Add(3 * time.Hour),
			assignedTo:  partnerID,
			strategy:    chModel.AssignmentStrategyLeastCompleted,
			priority:    chModel.PriorityMedium,
			points:      10,
			labels:      []string{"Kitchen"},
		},
		{
			name:        "Vacuum living room & hallways",
			description: "Vacuum rugs, sofa cushions, and entryway.",
			freqType:    chModel.FrequencyTypeWeekly,
			frequency:   1,
			freqMeta:    &chModel.FrequencyMetadata{Timezone: timezone},
			dueDate:     todayMorning.Add(48 * time.Hour),
			assignedTo:  adminID,
			strategy:    chModel.AssignmentStrategyRoundRobin,
			priority:    chModel.PriorityMedium,
			points:      20,
			labels:      []string{"Cleaning", "Weekly"},
		},
		{
			name:        "Inspect HVAC air filter",
			description: "Check furnace/AC intake filter and replace if dusty.",
			freqType:    chModel.FrequencyTypeInterval,
			frequency:   60,
			freqMeta:    &chModel.FrequencyMetadata{Unit: &daysUnit, Timezone: timezone},
			dueDate:     todayMorning.Add(14 * 24 * time.Hour),
			assignedTo:  partnerID,
			strategy:    chModel.AssignmentStrategyLeastCompleted,
			priority:    chModel.PriorityLow,
			points:      30,
			labels:      []string{"Home Maintenance"},
		},
	}

	for _, spec := range specs {
		assigned := spec.assignedTo
		chore := &chModel.Chore{
			Name:                spec.name,
			Description:         strPtr(spec.description),
			FrequencyType:       spec.freqType,
			Frequency:           spec.frequency,
			FrequencyMetadataV2: spec.freqMeta,
			NextDueDate:         timePtr(spec.dueDate),
			IsRolling:           true,
			AssignedTo:          &assigned,
			AssignStrategy:      spec.strategy,
			IsActive:            true,
			IsPrivate:           false,
			Notification:        false,
			CircleID:            circleID,
			CreatedBy:           adminID,
			UpdatedBy:           adminID,
			CreatedAt:           now,
			UpdatedAt:           now,
			Priority:            spec.priority,
			Points:              intPtr(spec.points),
		}

		choreID, err := h.choreRepo.CreateChoreWithAssignees(ctx, chore, assigneeIDs, adminID)
		if err != nil {
			logging.FromContext(c).Warnw("[nimi.local-session] failed to seed starter chore", "name", spec.name, "error", err)
			continue
		}

		var labelIDs []int
		for _, lblName := range spec.labels {
			if id, ok := labelByName[lblName]; ok && id > 0 {
				labelIDs = append(labelIDs, id)
			}
		}
		if len(labelIDs) > 0 {
			_ = h.labelRepo.AssignLabelsToChore(ctx, choreID, adminID, circleID, labelIDs, nil)
		}
	}
}
