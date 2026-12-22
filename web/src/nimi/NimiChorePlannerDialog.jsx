import {
  AutoAwesomeOutlined,
  CheckCircleOutline,
  Close,
  EventRepeat,
  GroupOutlined,
  StopCircleOutlined,
} from '@mui/icons-material'
import {
  Alert,
  Box,
  Button,
  Chip,
  Divider,
  FormControl,
  FormLabel,
  IconButton,
  Input,
  Modal,
  ModalDialog,
  Option,
  Select,
  Sheet,
  Stack,
  Tab,
  TabList,
  Tabs,
  Textarea,
  Typography,
} from '@mui/joy'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import PropTypes from 'prop-types'
import { useEffect, useMemo, useRef, useState } from 'react'

import { useChores, useCreateChore } from '../queries/ChoreQueries'
import { useCircleMembers, useUserProfile } from '../queries/UserQueries'
import { useNotification } from '../service/NotificationProvider'
import { GetLabels } from '../utils/Fetcher'
import {
  commitAcceptedChoreDraft,
  formatAssignStrategyLabel,
  formatPriorityLabel,
  formatRecurrenceLabel,
  PLANNER_SLOT_ID,
  runChorePlannerStream,
} from './planner'
import { subscribeToNimiShellLifecycle } from './shell-lifecycle'

const DRAFT_EXAMPLES = [
  'Replace water filter every 90 days, rotate fairly between household members, high priority',
  'Deep clean refrigerator shelves every 2 months, round robin, medium priority',
  'Check tire pressure and windshield washer fluid every 30 days',
]

const PLAN_EXAMPLES = [
  'Summarize overdue chores and weekly household rotation balance',
  'Suggest a realistic weekend maintenance checklist from our upcoming tasks',
]

const NimiChorePlannerDialog = ({ onClose, open }) => {
  const queryClient = useQueryClient()
  const { showError, showSuccess } = useNotification()
  const { data: userProfile } = useUserProfile({ enabled: open })
  const { data: membersData } = useCircleMembers()
  const { data: labelsData = [] } = useQuery({
    queryKey: ['labels'],
    enabled: open && Boolean(localStorage.getItem('token')),
    queryFn: async () => {
      try {
        const data = await GetLabels()
        return Array.isArray(data?.res)
          ? data.res
          : Array.isArray(data)
            ? data
            : []
      } catch {
        return []
      }
    },
  })
  const { data: choresData } = useChores(false, { enabled: open })
  const createChoreMutation = useCreateChore()

  const [mode, setMode] = useState('draft')
  const [prompt, setPrompt] = useState('')
  const [streaming, setStreaming] = useState(false)
  const [streamText, setStreamText] = useState('')
  const [draft, setDraft] = useState(null)
  const [errorMessage, setErrorMessage] = useState('')
  const [savedNotice, setSavedNotice] = useState('')
  const [saving, setSaving] = useState(false)

  const abortControllerRef = useRef(null)

  useEffect(() => {
    if (!open && abortControllerRef.current) {
      abortControllerRef.current.abort()
      abortControllerRef.current = null
      setStreaming(false)
    }
  }, [open])

  useEffect(() => {
    return subscribeToNimiShellLifecycle({
      onCancelActiveAi: () => {
        if (abortControllerRef.current) {
          abortControllerRef.current.abort()
          abortControllerRef.current = null
          setStreaming(false)
        }
      },
      onClearPrivateAiState: () => {
        if (abortControllerRef.current) {
          abortControllerRef.current.abort()
          abortControllerRef.current = null
          setStreaming(false)
        }
        setStreamText('')
        setDraft(null)
        setErrorMessage('')
        setSavedNotice('')
      },
    })
  }, [])

  const householdContext = useMemo(() => {
    const now = new Date()
    const todayIso = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`
    const timezone =
      userProfile?.timezone ||
      Intl.DateTimeFormat().resolvedOptions().timeZone ||
      'UTC'

    const members = Array.isArray(membersData?.res)
      ? membersData.res.map(member => ({
          userId: member.userId ?? member.id,
          displayName:
            member.displayName ||
            member.username ||
            `Member #${member.userId ?? member.id}`,
          username: member.username,
          role: member.role,
        }))
      : userProfile?.id
        ? [
            {
              userId: userProfile.id,
              displayName:
                userProfile.displayName || userProfile.username || 'Home',
              username: userProfile.username,
            },
          ]
        : []

    const labels = Array.isArray(labelsData)
      ? labelsData.map(label => ({
          id: label.id,
          name: label.name,
          color: label.color,
        }))
      : []

    const chores = Array.isArray(choresData?.res)
      ? choresData.res.map(chore => ({
          id: chore.id,
          name: chore.name,
          frequencyType: chore.frequencyType,
          frequency: chore.frequency,
          frequencyUnit: chore.frequencyMetadata?.unit,
          nextDueDate: chore.nextDueDate || null,
          assignedTo: chore.assignedTo ?? null,
          assignStrategy: chore.assignStrategy,
          priority: chore.priority ?? 0,
          isActive: chore.isActive !== false,
          labels: Array.isArray(chore.labelsV2)
            ? chore.labelsV2.map(item => item.name).filter(Boolean)
            : [],
        }))
      : []

    return {
      todayIso,
      timezone,
      currentUserId: userProfile?.id ?? members[0]?.userId ?? null,
      members,
      labels,
      chores,
    }
  }, [choresData?.res, labelsData, membersData?.res, userProfile])

  const handleModeChange = (_event, nextMode) => {
    if (!nextMode || streaming) return
    setMode(nextMode)
    setErrorMessage('')
    setSavedNotice('')
  }

  const handleCancel = () => {
    if (abortControllerRef.current) {
      abortControllerRef.current.abort()
      abortControllerRef.current = null
    }
  }

  const handleGenerate = async () => {
    if (streaming) return
    const effectivePrompt =
      prompt.trim() || (mode === 'plan' ? PLAN_EXAMPLES[0] : '')

    if (mode === 'draft' && !effectivePrompt) {
      setErrorMessage(
        'Describe the chore or maintenance schedule you want to add.',
      )
      return
    }

    setErrorMessage('')
    setSavedNotice('')
    setStreamText('')
    if (mode === 'draft') {
      setDraft(null)
    }

    const controller = new AbortController()
    abortControllerRef.current = controller
    setStreaming(true)

    try {
      const result = await runChorePlannerStream({
        mode,
        promptText: effectivePrompt,
        householdContext,
        signal: controller.signal,
        onDelta: accumulated => {
          setStreamText(accumulated)
        },
      })

      if (result.status === 'connection-required') {
        // Nimi Center handles connection / slot setup guidance without redundant app toasts.
        return
      }

      if (result.status === 'canceled') {
        return
      }

      if (result.status === 'failed') {
        setErrorMessage(result.message || 'Unable to generate a response.')
        return
      }

      setStreamText(result.text)
      if (mode === 'draft') {
        setDraft(result.draft)
      }
    } finally {
      if (abortControllerRef.current === controller) {
        abortControllerRef.current = null
      }
      setStreaming(false)
    }
  }

  const handleApplyDraft = async () => {
    if (!draft || saving) return
    setSaving(true)
    setErrorMessage('')
    setSavedNotice('')

    try {
      const { payload } = await commitAcceptedChoreDraft(
        draft,
        householdContext,
        nextPayload => createChoreMutation.mutateAsync(nextPayload),
      )
      await queryClient.invalidateQueries({ queryKey: ['chores'] })
      setDraft(null)
      setSavedNotice(`Added "${payload.name}" to your household chores.`)
      showSuccess({
        title: 'Chore added',
        message: `"${payload.name}" was saved to Donetick.`,
      })
    } catch (error) {
      const message =
        error instanceof Error ? error.message : 'Failed to save chore.'
      setErrorMessage(message)
      showError({
        title: 'Could not add chore',
        message,
      })
    } finally {
      setSaving(false)
    }
  }

  const handleDiscardDraft = () => {
    if (saving) return
    setDraft(null)
    setErrorMessage('')
  }

  const memberNameById = useMemo(() => {
    const map = new Map()
    for (const member of householdContext.members) {
      map.set(member.userId, member.displayName)
    }
    return map
  }, [householdContext.members])

  const examples = mode === 'draft' ? DRAFT_EXAMPLES : PLAN_EXAMPLES

  return (
    <Modal open={open} onClose={onClose}>
      <ModalDialog
        aria-labelledby='nimi-chore-planner-title'
        data-testid='nimi-donetick-ai-dialog'
        sx={{
          maxWidth: 680,
          width: 'min(94vw, 680px)',
          maxHeight: '90dvh',
          overflowY: 'auto',
          p: 2.5,
          gap: 2,
        }}
      >
        <Box
          sx={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 1.5,
            flexWrap: 'wrap',
          }}
        >
          <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
            <AutoAwesomeOutlined color='primary' />
            <Typography id='nimi-chore-planner-title' level='title-lg'>
              AI Chore &amp; Maintenance Planner
            </Typography>
          </Box>
          <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
            <nimi-model-pill slot-id={PLANNER_SLOT_ID} />
            <IconButton
              aria-label='Close planner'
              size='sm'
              variant='plain'
              onClick={onClose}
            >
              <Close />
            </IconButton>
          </Box>
        </Box>

        <Tabs value={mode} onChange={handleModeChange}>
          <TabList variant='soft' sx={{ borderRadius: 'md', p: 0.5 }}>
            <Tab
              value='draft'
              data-testid='nimi-donetick-mode-draft'
              sx={{ flex: 1, borderRadius: 'sm' }}
            >
              Natural-Language Chore Draft
            </Tab>
            <Tab
              value='plan'
              data-testid='nimi-donetick-mode-plan'
              sx={{ flex: 1, borderRadius: 'sm' }}
            >
              Weekly Plan &amp; Fairness
            </Tab>
          </TabList>
        </Tabs>

        <Box>
          <Typography level='body-xs' textColor='text.secondary' sx={{ mb: 1 }}>
            {mode === 'draft'
              ? 'Describe a recurring chore or home maintenance schedule. Review the structured draft before saving.'
              : `Grounded in ${householdContext.chores.length} active chore(s) across ${householdContext.members.length} household member(s).`}
          </Typography>
          <Stack
            direction='row'
            spacing={0.75}
            useFlexGap
            sx={{ flexWrap: 'wrap', mb: 1.25 }}
          >
            {examples.map(example => (
              <Chip
                key={example}
                size='sm'
                variant='soft'
                color='neutral'
                onClick={() => setPrompt(example)}
                sx={{ cursor: 'pointer', maxWidth: '100%' }}
              >
                {example}
              </Chip>
            ))}
          </Stack>
          <Textarea
            slotProps={{
              textarea: {
                'data-testid': 'nimi-donetick-prompt-input',
              },
            }}
            minRows={3}
            maxRows={6}
            placeholder={
              mode === 'draft'
                ? 'e.g. Replace water filter every 90 days, rotate fairly between household members, high priority'
                : 'Ask for a weekly schedule or fairness breakdown (leave blank for default summary)'
            }
            value={prompt}
            onChange={event => setPrompt(event.target.value)}
            onKeyDown={event => {
              if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
                event.preventDefault()
                void handleGenerate()
              }
            }}
          />
        </Box>

        <Box
          sx={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 1,
          }}
        >
          <Typography level='body-xs' textColor='text.tertiary'>
            AI suggestions are drafts for your review before saving to SQLite.
          </Typography>
          <Stack direction='row' spacing={1}>
            {streaming && (
              <Button
                color='danger'
                variant='soft'
                size='sm'
                startDecorator={<StopCircleOutlined />}
                data-testid='nimi-donetick-cancel-btn'
                onClick={handleCancel}
              >
                Stop
              </Button>
            )}
            <Button
              size='sm'
              loading={streaming}
              startDecorator={<AutoAwesomeOutlined />}
              data-testid='nimi-donetick-generate-btn'
              onClick={() => void handleGenerate()}
            >
              {mode === 'draft' ? 'Draft Chore' : 'Summarize Plan'}
            </Button>
          </Stack>
        </Box>

        {errorMessage && (
          <Alert color='danger' variant='soft' role='alert'>
            {errorMessage}
          </Alert>
        )}

        {savedNotice && (
          <Alert
            color='success'
            variant='soft'
            startDecorator={<CheckCircleOutline />}
            data-testid='nimi-donetick-saved-notice'
          >
            {savedNotice}
          </Alert>
        )}

        {streamText && (
          <Sheet
            variant='soft'
            data-testid='nimi-donetick-stream-output'
            sx={{
              p: 1.5,
              borderRadius: 'md',
              maxHeight: 220,
              overflowY: 'auto',
              whiteSpace: 'pre-wrap',
              fontSize: '0.875rem',
              lineHeight: 1.55,
            }}
          >
            {streamText}
          </Sheet>
        )}

        {mode === 'draft' && draft && (
          <Sheet
            variant='outlined'
            data-testid='nimi-donetick-draft-preview'
            sx={{
              p: 2,
              borderRadius: 'md',
              display: 'flex',
              flexDirection: 'column',
              gap: 1.5,
            }}
          >
            <Box
              sx={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 1,
              }}
            >
              <Typography level='title-sm'>Structured Chore Draft</Typography>
              <Stack direction='row' spacing={0.75}>
                <Chip
                  size='sm'
                  variant='soft'
                  color='primary'
                  startDecorator={<EventRepeat />}
                >
                  {formatRecurrenceLabel(draft)}
                </Chip>
                <Chip size='sm' variant='soft' color='neutral'>
                  {formatPriorityLabel(draft.priority)}
                </Chip>
              </Stack>
            </Box>

            <FormControl size='sm'>
              <FormLabel>Chore name</FormLabel>
              <Input
                value={draft.name}
                onChange={event =>
                  setDraft(prev =>
                    prev ? { ...prev, name: event.target.value } : prev,
                  )
                }
              />
            </FormControl>

            <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1.5}>
              <FormControl size='sm' sx={{ flex: 1 }}>
                <FormLabel>Rotation strategy</FormLabel>
                <Select
                  value={draft.assignStrategy}
                  onChange={(_event, value) => {
                    if (!value) return
                    setDraft(prev =>
                      prev ? { ...prev, assignStrategy: value } : prev,
                    )
                  }}
                >
                  <Option value='round_robin'>
                    {formatAssignStrategyLabel('round_robin')}
                  </Option>
                  <Option value='least_completed'>
                    {formatAssignStrategyLabel('least_completed')}
                  </Option>
                  <Option value='least_assigned'>
                    {formatAssignStrategyLabel('least_assigned')}
                  </Option>
                  <Option value='random_except_last_assigned'>
                    {formatAssignStrategyLabel('random_except_last_assigned')}
                  </Option>
                  <Option value='keep_last_assigned'>
                    {formatAssignStrategyLabel('keep_last_assigned')}
                  </Option>
                  <Option value='no_assignee'>
                    {formatAssignStrategyLabel('no_assignee')}
                  </Option>
                </Select>
              </FormControl>

              <FormControl size='sm' sx={{ flex: 1 }}>
                <FormLabel>Priority</FormLabel>
                <Select
                  value={draft.priority}
                  onChange={(_event, value) => {
                    if (value === null || value === undefined) return
                    setDraft(prev =>
                      prev ? { ...prev, priority: Number(value) } : prev,
                    )
                  }}
                >
                  <Option value={1}>{formatPriorityLabel(1)}</Option>
                  <Option value={2}>{formatPriorityLabel(2)}</Option>
                  <Option value={3}>{formatPriorityLabel(3)}</Option>
                  <Option value={4}>{formatPriorityLabel(4)}</Option>
                  <Option value={0}>{formatPriorityLabel(0)}</Option>
                </Select>
              </FormControl>

              <FormControl size='sm' sx={{ flex: 1 }}>
                <FormLabel>Next due date</FormLabel>
                <Input
                  type='date'
                  value={draft.nextDueDate}
                  onChange={event =>
                    setDraft(prev =>
                      prev
                        ? { ...prev, nextDueDate: event.target.value }
                        : prev,
                    )
                  }
                />
              </FormControl>
            </Stack>

            <Box
              sx={{
                display: 'flex',
                flexWrap: 'wrap',
                gap: 0.75,
                alignItems: 'center',
              }}
            >
              <Chip
                size='sm'
                variant='outlined'
                startDecorator={<GroupOutlined />}
              >
                {draft.assigneeIds.length > 0
                  ? draft.assigneeIds
                      .map(id => memberNameById.get(id) || `#${id}`)
                      .join(', ')
                  : 'Unassigned'}
              </Chip>
              {draft.labelNames.map(label => (
                <Chip key={label} size='sm' variant='soft' color='success'>
                  {label}
                </Chip>
              ))}
              {draft.subTasks.length > 0 && (
                <Chip size='sm' variant='soft' color='neutral'>
                  {draft.subTasks.length} checklist step(s)
                </Chip>
              )}
            </Box>

            <Divider />

            <Box sx={{ display: 'flex', justifyContent: 'flex-end', gap: 1 }}>
              <Button
                variant='plain'
                color='neutral'
                disabled={saving}
                data-testid='nimi-donetick-discard-btn'
                onClick={handleDiscardDraft}
              >
                Discard
              </Button>
              <Button
                variant='solid'
                color='primary'
                loading={saving}
                disabled={!draft.name.trim()}
                data-testid='nimi-donetick-apply-btn'
                onClick={() => void handleApplyDraft()}
              >
                Add Chore
              </Button>
            </Box>
          </Sheet>
        )}
      </ModalDialog>
    </Modal>
  )
}

NimiChorePlannerDialog.propTypes = {
  onClose: PropTypes.func.isRequired,
  open: PropTypes.bool.isRequired,
}

export default NimiChorePlannerDialog
