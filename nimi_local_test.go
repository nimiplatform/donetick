package main

import (
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/stretchr/testify/require"
)

func TestNimiHostKeyMiddleware(t *testing.T) {
	gin.SetMode(gin.TestMode)
	const expectedKey = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"

	router := gin.New()
	router.Use(nimiHostKeyMiddleware(expectedKey))
	router.GET("/api/v1/health", func(c *gin.Context) {
		c.Status(http.StatusOK)
	})

	t.Run("rejects missing host key with 403", func(t *testing.T) {
		req := httptest.NewRequest(http.MethodGet, "/api/v1/health", nil)
		rec := httptest.NewRecorder()
		router.ServeHTTP(rec, req)
		require.Equal(t, http.StatusForbidden, rec.Code)
	})

	t.Run("rejects wrong host key with 403", func(t *testing.T) {
		req := httptest.NewRequest(http.MethodGet, "/api/v1/health", nil)
		req.Header.Set(nimiHostKeyHeader, "wrong-key")
		rec := httptest.NewRecorder()
		router.ServeHTTP(rec, req)
		require.Equal(t, http.StatusForbidden, rec.Code)
	})

	t.Run("accepts exact host key with 200", func(t *testing.T) {
		req := httptest.NewRequest(http.MethodGet, "/api/v1/health", nil)
		req.Header.Set(nimiHostKeyHeader, expectedKey)
		rec := httptest.NewRecorder()
		router.ServeHTTP(rec, req)
		require.Equal(t, http.StatusOK, rec.Code)
	})
}

func TestRegisterNimiLocalRoutesRequiresHostKey(t *testing.T) {
	gin.SetMode(gin.TestMode)

	t.Run("does not expose local-session route when host key env is unset", func(t *testing.T) {
		t.Setenv("DONETICK_NIMI_HOST_KEY", "")
		router := gin.New()
		registerNimiLocalRoutes(router, &nimiLocalHandler{})

		req := httptest.NewRequest(http.MethodPost, "/api/v1/nimi/local-session", nil)
		rec := httptest.NewRecorder()
		router.ServeHTTP(rec, req)
		require.Equal(t, http.StatusNotFound, rec.Code)
	})

	t.Run("registers local-session route when host key env is set", func(t *testing.T) {
		t.Setenv("DONETICK_NIMI_HOST_KEY", "test-key")
		router := gin.New()
		registerNimiLocalRoutes(router, &nimiLocalHandler{})

		found := false
		for _, route := range router.Routes() {
			if route.Method == http.MethodPost && route.Path == "/api/v1/nimi/local-session" {
				found = true
				break
			}
		}
		require.True(t, found)
	})
}
