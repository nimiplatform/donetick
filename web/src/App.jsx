import './styles/safe-area.css'

import { Box, useColorScheme } from '@mui/joy'
import PropTypes from 'prop-types'
import { useCallback, useEffect } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'

import MobileBottomNav from '@/views/components/MobileBottomNav'
import NavBar from '@/views/components/NavBar'

import { registerCapacitorListeners } from './CapacitorListener'
import GlobalQuickAdd from './components/GlobalQuickAdd'
import PullToRefresh from './components/PullToRefresh'
import TaskRouteLayout from './components/TaskRouteLayout'
import TimezonePrompt from './components/TimezonePrompt'
import { viewportMedia } from './constants/responsive'
import { AppUpdateContext } from './contexts/AppUpdateContext'
import { ImpersonateUserProvider } from './contexts/ImpersonateUserContext'
import { KeyboardShortcutScopeProvider } from './contexts/KeyboardShortcutScopeContext'
import { NavBarTitleProvider } from './contexts/NavBarTitleContext'
import { PaywallProvider } from './contexts/PaywallContext'
import SSEProvider from './contexts/SSEContext'
import useAppBadgeSync from './hooks/useAppBadgeSync'
import { AuthProvider } from './hooks/useAuth.jsx'
import useLocalNotificationSync from './hooks/useLocalNotificationSync'
import useOnboardingGate from './hooks/useOnboardingGate'
import useStatusBar from './hooks/useStatusBar'
import { useSyncOnReconnect } from './hooks/useSyncOnReconnect'
import { useResource } from './queries/ResourceQueries'
import { GlobalSearchProvider } from './search/GlobalSearchContext'
import { recordRoute } from './service/DiagnosticsSession'
import NetworkBanner from './views/components/NetworkBanner'

const add = className => {
  document.getElementById('root').classList.add(className)
}

const remove = className => {
  document.getElementById('root').classList.remove(className)
}

const NOOP_UPDATE_CONTEXT = {
  updateAvailable: false,
  isUpdating: false,
  applyUpdate: async () => {},
}

const AppUpdateProvider = ({ children }) => (
  <AppUpdateContext.Provider value={NOOP_UPDATE_CONTEXT}>
    {children}
  </AppUpdateContext.Provider>
)

AppUpdateProvider.propTypes = { children: PropTypes.node }

const AppContent = () => {
  const location = useLocation()
  useSyncOnReconnect()
  useAppBadgeSync()
  useLocalNotificationSync()

  // Every route renders through this Outlet, so one listener here gives crash
  // reports the trail that led to the failure.
  useEffect(() => {
    recordRoute(location.pathname)
  }, [location.pathname])

  // First-launch native users see the onboarding flow before anything else.
  const isRedirectingToOnboarding = useOnboardingGate()

  // Initialize status bar with theme-aware configuration
  useStatusBar()

  if (isRedirectingToOnboarding) return null

  return (
    <AppUpdateProvider>
      <div>
        <ImpersonateUserProvider>
          <TimezonePrompt />
          <NavBarTitleProvider>
            <GlobalQuickAdd>
              <PullToRefresh>
                <Box
                  sx={{
                    alignItems: 'stretch',
                    display: 'flex',
                    flexDirection: 'column',
                    width: '100%',
                    // Only force full viewport height on desktop, where the
                    // sidebar NavBar needs to span the full column height. On
                    // mobile the NavBar isn't a sidebar, so forcing 100dvh here
                    // just leaves blank space below short pages once you scroll.
                    [viewportMedia.desktopNav]: {
                      flexDirection: 'row',
                      minHeight: '100dvh',
                    },
                  }}
                >
                  <NavBar />
                  <Box sx={{ flex: 1, minWidth: 0, width: '100%' }}>
                    <TaskRouteLayout />
                    <MobileBottomNav />
                  </Box>
                </Box>
              </PullToRefresh>
            </GlobalQuickAdd>
          </NavBarTitleProvider>
        </ImpersonateUserProvider>
      </div>
    </AppUpdateProvider>
  )
}

function App() {
  const resource = useResource()
  const { mode, systemMode } = useColorScheme()
  const navigate = useNavigate()

  // startOpenReplay()

  const setThemeClass = useCallback(() => {
    const value = JSON.parse(localStorage.getItem('themeMode')) || mode

    if (value === 'system') {
      if (systemMode === 'dark') {
        return add('dark')
      }
      return remove('dark')
    }

    if (value === 'dark') {
      return add('dark')
    }

    return remove('dark')
  }, [mode, systemMode])

  useEffect(() => {
    setThemeClass()
  }, [setThemeClass])

  useEffect(() => {
    registerCapacitorListeners(navigate)
  }, [navigate])

  return (
    <div>
      <NetworkBanner />

      <AuthProvider>
        <SSEProvider>
          <GlobalSearchProvider>
            <KeyboardShortcutScopeProvider>
              <PaywallProvider>
                <AppContent />
              </PaywallProvider>
            </KeyboardShortcutScopeProvider>
          </GlobalSearchProvider>
        </SSEProvider>
      </AuthProvider>
    </div>
  )
}

export default App
