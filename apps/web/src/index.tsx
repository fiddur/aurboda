import './zod-jitless.js'
import { QueryClientProvider } from '@tanstack/react-query'
import { ReactQueryDevtools } from '@tanstack/react-query-devtools'
import axios from 'axios'
import { render } from 'preact'
import { LocationProvider, Route, Router, useLocation } from 'preact-iso'

import { askToConfirm, ConfirmDialog } from './components/ConfirmDialog/index.jsx'
import { ErrorBoundary } from './components/ErrorBoundary.jsx'
import { Footer } from './components/Footer.jsx'
import { GuestBar } from './components/GuestBar.jsx'
import { Header } from './components/Header.jsx'
import { MobileBottomBar } from './components/MobileBottomBar.jsx'
import { OfflineNotice } from './components/OfflineNotice.jsx'
import { PageMain } from './components/PageMain.jsx'
import { PlanBanner } from './components/PlanBanner.jsx'
import { Sidebar } from './components/Sidebar.jsx'
import { useBrowserTimezoneDefault } from './components/useBrowserTimezoneDefault.js'
import { useLiveNotifications } from './components/useLiveNotifications.js'
import { useNotificationReadParam } from './components/useNotificationReadParam.js'
import { usePushReconcile } from './components/usePushReconcile.js'
import { API_URL } from './config.js'
import { handBackAuthToNative, isEmbedded, readNativeAuth } from './embed.js'
import { lazyPage } from './lazyPage.js'
import { watchStyles } from './missedStyles.js'
import { NotFound } from './pages/_404.jsx'
import {
  shouldShowGuestBar,
  shouldShowNav,
  shouldShowOfflineNotice,
  shouldShowPlanBanner,
  shouldShowSiteFooter,
} from './shell.js'
import { separateAccounts } from './state/account-change.js'
import { renewSessionToken } from './state/api/sessions.js'
import { auth, refreshStatus, setStatusKeeper, storedAuth } from './state/auth.js'
import { createConfirmRetry, markSessionUser } from './state/confirm.js'
import { dropKept, keptQueries, lookAfterKept, pageRenewal } from './state/kept.js'
import { followOtherTabs, leaveEndedSession, reloadStaleRestoredPages } from './state/leave-session.js'
import { keepShellOffline } from './state/offline-shell.js'
import { queryClient } from './state/queryClient.js'
import { guardReplacing } from './state/replacing.js'
import { reportAnswers, serverReach, watchConnection } from './state/server-reach.js'
import { createSessionCheck } from './state/session-check.js'
import { createSessionRenewal, RENEWAL_CHECK_MS } from './state/session-renewal.js'
import { useInAppHistory } from './utils/inAppHistory.js'
import './style.scss'

const ActivityTypeItem = lazyPage(() => import('./pages/ActivityTypeItem/index.jsx'), 'ActivityTypeItem')
const ActivityTypeMeta = lazyPage(() => import('./pages/ActivityTypeMeta/index.jsx'), 'ActivityTypeMeta')
const MuscleGroup = lazyPage(() => import('./pages/MuscleGroup/index.jsx'), 'MuscleGroup')
const StrengthScore = lazyPage(() => import('./pages/StrengthScore/index.jsx'), 'StrengthScore')
const ActivityTypes = lazyPage(() => import('./pages/ActivityTypes/index.jsx'), 'ActivityTypes')
const AddData = lazyPage(() => import('./pages/AddData/index.jsx'), 'AddData')
const AdminSettings = lazyPage(() => import('./pages/AdminSettings/index.jsx'), 'AdminSettings')
const AdminUsers = lazyPage(() => import('./pages/AdminUsers/index.jsx'), 'AdminUsers')
const AdminUserDetail = lazyPage(() => import('./pages/AdminUsers/Detail.jsx'), 'AdminUserDetail')
const AuditLog = lazyPage(() => import('./pages/AuditLog/index.jsx'), 'AuditLog')
const AuthorizeInteraction = lazyPage(
  () => import('./pages/AuthorizeInteraction/index.jsx'),
  'AuthorizeInteraction',
)
const Challenges = lazyPage(() => import('./pages/Challenges/index.jsx'), 'Challenges')
const ChallengeJoin = lazyPage(() => import('./pages/Challenges/Join.jsx'), 'ChallengeJoin')
const JoinedChallenge = lazyPage(() => import('./pages/Challenges/JoinedChallenge.jsx'), 'JoinedChallenge')
const Changelog = lazyPage(() => import('./pages/Changelog/index.jsx'), 'Changelog')
const Chart = lazyPage(() => import('./pages/Chart/index.jsx'), 'Chart')
const CheckIns = lazyPage(() => import('./pages/CheckIns/index.jsx'), 'CheckIns')
const CheckInEditor = lazyPage(() => import('./pages/CheckIns/Editor.jsx'), 'CheckInEditor')
const CheckInFill = lazyPage(() => import('./pages/CheckIns/FillIn.jsx'), 'CheckInFill')
const ConfirmOidc = lazyPage(() => import('./pages/ConfirmOidc/index.jsx'), 'ConfirmOidc')
const Correlations = lazyPage(() => import('./pages/Correlations/index.jsx'), 'Correlations')
const Dashboards = lazyPage(() => import('./pages/Dashboards/index.jsx'), 'Dashboards')
const Data = lazyPage(() => import('./pages/Data/index.jsx'), 'Data')
const ActivityWatchAndroidSource = lazyPage(
  () => import('./pages/DataSources/ActivityWatchAndroidSource.jsx'),
  'ActivityWatchAndroidSource',
)
const ActivityWatchDesktopSource = lazyPage(
  () => import('./pages/DataSources/ActivityWatchDesktopSource.jsx'),
  'ActivityWatchDesktopSource',
)
const AndroidAppSource = lazyPage(
  () => import('./pages/DataSources/AndroidAppSource.jsx'),
  'AndroidAppSource',
)
const AurbodaSource = lazyPage(() => import('./pages/DataSources/AurbodaSource.jsx'), 'AurbodaSource')
const CalendarsSource = lazyPage(() => import('./pages/DataSources/CalendarsSource.jsx'), 'CalendarsSource')
const DropboxSource = lazyPage(() => import('./pages/DataSources/DropboxSource.jsx'), 'DropboxSource')
const GarminSource = lazyPage(() => import('./pages/DataSources/GarminSource.jsx'), 'GarminSource')
const GravlSource = lazyPage(() => import('./pages/DataSources/GravlSource.jsx'), 'GravlSource')
const HealthBridgeSource = lazyPage(
  () => import('./pages/DataSources/HealthBridgeSource.jsx'),
  'HealthBridgeSource',
)
const HomeAssistantSource = lazyPage(
  () => import('./pages/DataSources/HomeAssistantSource.jsx'),
  'HomeAssistantSource',
)
const DataSources = lazyPage(() => import('./pages/DataSources/index.jsx'), 'DataSources')
const ImportIndex = lazyPage(() => import('./pages/DataSources/Import/ImportIndex.jsx'), 'ImportIndex')
const ArchiveImport = lazyPage(() => import('./pages/DataSources/Import/ArchiveImport.jsx'), 'ArchiveImport')
const CronometerImport = lazyPage(
  () => import('./pages/DataSources/Import/CronometerImport.jsx'),
  'CronometerImport',
)
const LastFmSource = lazyPage(() => import('./pages/DataSources/LastFmSource.jsx'), 'LastFmSource')
const NextcloudSource = lazyPage(() => import('./pages/DataSources/NextcloudSource.jsx'), 'NextcloudSource')
const OuraSource = lazyPage(() => import('./pages/DataSources/OuraSource.jsx'), 'OuraSource')
const OwnTracksSource = lazyPage(() => import('./pages/DataSources/OwnTracksSource.jsx'), 'OwnTracksSource')
const WeatherSource = lazyPage(() => import('./pages/DataSources/WeatherSource.jsx'), 'WeatherSource')
const RescueTimeSource = lazyPage(
  () => import('./pages/DataSources/RescueTimeSource.jsx'),
  'RescueTimeSource',
)
const StravaSource = lazyPage(() => import('./pages/DataSources/StravaSource.jsx'), 'StravaSource')
const WithingsSource = lazyPage(() => import('./pages/DataSources/WithingsSource.jsx'), 'WithingsSource')
const WahooSource = lazyPage(() => import('./pages/DataSources/WahooSource.jsx'), 'WahooSource')
const DeductionRules = lazyPage(() => import('./pages/DeductionRules/index.jsx'), 'DeductionRules')
const DeductionRuleDetail = lazyPage(
  () => import('./pages/DeductionRules/RuleDetail.jsx'),
  'DeductionRuleDetail',
)
const EntityDetail = lazyPage(() => import('./pages/EntityDetail/index.jsx'), 'EntityDetail')
const Feed = lazyPage(() => import('./pages/Feed/index.jsx'), 'Feed')
const FoodItemDetail = lazyPage(() => import('./pages/FoodItems/FoodItemDetail.jsx'), 'FoodItemDetail')
const FoodItems = lazyPage(() => import('./pages/FoodItems/index.jsx'), 'FoodItems')
const Goals = lazyPage(() => import('./pages/Goals/index.jsx'), 'Goals')
const Help = lazyPage(() => import('./pages/Help/index.jsx'), 'Help')
const Home = lazyPage(() => import('./pages/Home/index.jsx'), 'Home')
const Journal = lazyPage(() => import('./pages/Journal/index.jsx'), 'Journal')
const Login = lazyPage(() => import('./pages/Login/index.jsx'), 'Login')
const OAuthAuthorize = lazyPage(() => import('./pages/OAuthAuthorize/index.jsx'), 'OAuthAuthorize')
const LoginOidc = lazyPage(() => import('./pages/OidcSignIn/index.jsx'), 'LoginOidc')
const SignupOidc = lazyPage(() => import('./pages/OidcSignIn/index.jsx'), 'SignupOidc')
const LinkOidc = lazyPage(() => import('./pages/OidcSignIn/index.jsx'), 'LinkOidc')
const Recover = lazyPage(() => import('./pages/AccountRecovery/index.jsx'), 'Recover')
const RecoverRequest = lazyPage(() => import('./pages/AccountRecovery/index.jsx'), 'RecoverRequest')
const VerifyEmail = lazyPage(() => import('./pages/AccountRecovery/index.jsx'), 'VerifyEmail')
const Meals = lazyPage(() => import('./pages/Meals/index.jsx'), 'Meals')
const AddFood = lazyPage(() => import('./pages/Meals/AddFood.jsx'), 'AddFood')
const SharedRecipe = lazyPage(() => import('./pages/Meals/SharedRecipe.jsx'), 'SharedRecipe')
const MealDetail = lazyPage(() => import('./pages/Meals/MealDetail.jsx'), 'MealDetail')
const MealTypeMeta = lazyPage(() => import('./pages/MealTypeMeta/index.jsx'), 'MealTypeMeta')
const Media = lazyPage(() => import('./pages/Media/index.jsx'), 'Media')
const MediaArtist = lazyPage(() => import('./pages/Media/Artist.jsx'), 'MediaArtist')
const MediaKinds = lazyPage(() => import('./pages/Media/Kinds.jsx'), 'MediaKinds')
const MetricMeta = lazyPage(() => import('./pages/MetricMeta/index.jsx'), 'MetricMeta')
const MetricTypes = lazyPage(() => import('./pages/MetricTypes/index.jsx'), 'MetricTypes')
const Notifications = lazyPage(() => import('./pages/Notifications/index.jsx'), 'Notifications')
const RecipeSites = lazyPage(() => import('./pages/RecipeSites/index.jsx'), 'RecipeSites')
const Reminders = lazyPage(() => import('./pages/Reminders/index.jsx'), 'Reminders')
const OfficialFeed = lazyPage(() => import('./pages/OfficialFeed/index.jsx'), 'OfficialFeed')
const PublicTag = lazyPage(() => import('./pages/PublicTag/index.jsx'), 'PublicTag')
const People = lazyPage(() => import('./pages/People/index.jsx'), 'People')
const Places = lazyPage(() => import('./pages/Places/index.jsx'), 'Places')
const RoutesPage = lazyPage(() => import('./pages/Routes/index.jsx'), 'Routes')
const RouteDetailPage = lazyPage(() => import('./pages/Routes/RouteDetail.jsx'), 'RouteDetail')
const SegmentsPage = lazyPage(() => import('./pages/Segments/index.jsx'), 'Segments')
const SegmentDetailPage = lazyPage(() => import('./pages/Segments/SegmentDetail.jsx'), 'SegmentDetail')
const Privacy = lazyPage(() => import('./pages/Privacy/index.jsx'), 'Privacy')
const PublicResource = lazyPage(() => import('./pages/PublicDashboard/index.jsx'), 'PublicResource')
const PublicArticles = lazyPage(() => import('./pages/PublicArticles/index.jsx'), 'PublicArticles')
const PublicProfile = lazyPage(() => import('./pages/PublicProfile/index.jsx'), 'PublicProfile')
const PublicPost = lazyPage(() => import('./pages/PublicPost/index.jsx'), 'PublicPost')
const AddReport = lazyPage(() => import('./pages/Reports/AddReport.jsx'), 'AddReport')
const ImportReports = lazyPage(() => import('./pages/Reports/ImportReports.jsx'), 'ImportReports')
const Reports = lazyPage(() => import('./pages/Reports/index.jsx'), 'Reports')
const ReportDetail = lazyPage(() => import('./pages/Reports/ReportDetail.jsx'), 'ReportDetail')
const CategoryDetail = lazyPage(
  () => import('./pages/ScreentimeCategories/CategoryDetail.jsx'),
  'CategoryDetail',
)
const ScreentimeCategories = lazyPage(
  () => import('./pages/ScreentimeCategories/index.jsx'),
  'ScreentimeCategories',
)
const Settings = lazyPage(() => import('./pages/Settings/index.jsx'), 'Settings')
const Signup = lazyPage(() => import('./pages/Signup/index.jsx'), 'Signup')
const Sleep = lazyPage(() => import('./pages/Sleep/index.jsx'), 'Sleep')
const StrengthLog = lazyPage(() => import('./pages/Strength/Session.jsx'), 'StrengthLog')
const StrengthHold = lazyPage(() => import('./pages/Strength/Hold.jsx'), 'StrengthHold')
const StrengthSession = lazyPage(() => import('./pages/Strength/Session.jsx'), 'StrengthSession')
const StrengthSessionSummary = lazyPage(
  () => import('./pages/Strength/SessionSummary.jsx'),
  'StrengthSessionSummary',
)
const StrengthPlanEditor = lazyPage(() => import('./pages/Strength/PlanEditor.jsx'), 'StrengthPlanEditor')
const StrengthProgress = lazyPage(() => import('./pages/Strength/Progress.jsx'), 'StrengthProgress')
const Fitness = lazyPage(() => import('./pages/Fitness/index.jsx'), 'Fitness')
const FitnessEdit = lazyPage(() => import('./pages/Fitness/Edit.jsx'), 'FitnessEdit')
const FitnessTestEditor = lazyPage(() => import('./pages/Fitness/TestEditor.jsx'), 'FitnessTestEditor')
const StrengthExercises = lazyPage(() => import('./pages/Strength/Exercises.jsx'), 'StrengthExercises')
const StrengthMuscles = lazyPage(() => import('./pages/Strength/Muscles.jsx'), 'StrengthMuscles')
const StrengthMusclesRedirect = lazyPage(
  () => import('./pages/Strength/MusclesRedirect.jsx'),
  'StrengthMusclesRedirect',
)
const StrengthWorkouts = lazyPage(() => import('./pages/Strength/Workouts.jsx'), 'StrengthWorkouts')
const Terms = lazyPage(() => import('./pages/Terms/index.jsx'), 'Terms')
const Tests = lazyPage(() => import('./pages/Tests/index.jsx'), 'Tests')
const Timeline = lazyPage(() => import('./pages/Timeline/index.jsx'), 'Timeline')
const TrainingLoad = lazyPage(() => import('./pages/TrainingLoad/index.jsx'), 'TrainingLoad')

function AppShell() {
  const { path } = useLocation()
  // Embedded in the native app's WebView: the app supplies navigation, so hide
  // all web chrome (header, sidebar, footer) and just render page content.
  const embedded = isEmbedded()
  const isLoggedIn = Boolean(auth.value.token)
  const showNav = !embedded && shouldShowNav(path, isLoggedIn)
  const showGuestBar = !embedded && shouldShowGuestBar(path, isLoggedIn)
  // Shown in the native app's WebView too: Android users would otherwise only see the 402s.
  const showPlanBanner = shouldShowPlanBanner(path, isLoggedIn)
  useInAppHistory()
  useBrowserTimezoneDefault()
  useNotificationReadParam()
  usePushReconcile()
  useLiveNotifications()

  return (
    <>
      {showNav && <Header />}
      {showNav && <Sidebar />}
      <div class="app-content">
        {showGuestBar && <GuestBar />}
        {shouldShowOfflineNotice(path, isLoggedIn) && <OfflineNotice path={path} />}
        {showPlanBanner && <PlanBanner />}
        <PageMain path={path}>
          <ErrorBoundary path={path}>
            <Router>
              <Route path="/u/:username/posts/:postId" component={PublicPost} />
              <Route path="/u/:username/articles" component={PublicArticles} />
              <Route path="/u/:username/:slug" component={PublicResource} />
              <Route path="/u/:username" component={PublicProfile} />
              <Route path="/dashboards" component={Dashboards} />
              <Route path="/shared-dashboards" component={Dashboards} />
              <Route path="/challenges/join" component={ChallengeJoin} />
              <Route path="/challenges/joined/:id" component={JoinedChallenge} />
              <Route path="/challenges" component={Challenges} />
              <Route path="/" component={Home} />
              <Route path="/blog" component={OfficialFeed} />
              <Route path="/tags/:tag" component={PublicTag} />
              <Route path="/login" component={Login} />
              <Route path="/signup" component={Signup} />
              <Route path="/login/oidc" component={LoginOidc} />
              <Route path="/oauth/authorize" component={OAuthAuthorize} />
              <Route path="/signup/oidc" component={SignupOidc} />
              <Route path="/settings/oidc-link" component={LinkOidc} />
              <Route path="/confirm/oidc" component={ConfirmOidc} />
              <Route path="/recover-request" component={RecoverRequest} />
              <Route path="/recover" component={Recover} />
              <Route path="/verify-email" component={VerifyEmail} />
              <Route path="/privacy" component={Privacy} />
              <Route path="/terms" component={Terms} />
              <Route path="/goals" component={Goals} />
              <Route path="/timeline" component={Timeline} />
              <Route path="/media" component={Media} />
              <Route path="/media/artist/:name" component={MediaArtist} />
              <Route path="/media/kinds" component={MediaKinds} />
              <Route path="/data" component={Data} />
              <Route path="/add" component={AddData} />
              <Route path="/food-items/:id" component={FoodItemDetail} />
              <Route path="/food-items" component={FoodItems} />
              <Route path="/recipe-sites" component={RecipeSites} />
              <Route path="/meals/share" component={SharedRecipe} />
              <Route path="/meals/:id/add" component={AddFood} />
              <Route path="/meals/:id" component={MealDetail} />
              <Route path="/meals" component={Meals} />
              <Route path="/meal-type/:name" component={MealTypeMeta} />
              <Route path="/reports/add" component={AddReport} />
              <Route path="/reports/import" component={ImportReports} />
              <Route path="/reports/:id" component={ReportDetail} />
              <Route path="/reports" component={Reports} />
              <Route path="/detail/:type/:id" component={EntityDetail} />
              <Route path="/feed" component={Feed} />
              <Route path="/authorize_interaction" component={AuthorizeInteraction} />
              <Route path="/activity-type/:name/item/:field/:value" component={ActivityTypeItem} />
              <Route path="/activity-type/:name/muscle/:field/:group" component={MuscleGroup} />
              <Route path="/activity-type/:name/strength-score/:field" component={StrengthScore} />
              <Route path="/activity-type/:name" component={ActivityTypeMeta} />
              <Route path="/metric/:metricName" component={MetricMeta} />
              <Route path="/strength/session/:id/summary" component={StrengthSessionSummary} />
              <Route path="/strength/session/:id" component={StrengthSession} />
              <Route path="/strength/live" component={StrengthSession} />
              <Route path="/strength/log" component={StrengthLog} />
              <Route path="/strength/hold" component={StrengthHold} />
              <Route path="/strength/plan/new" component={StrengthPlanEditor} />
              <Route path="/strength/plan/:id" component={StrengthPlanEditor} />
              <Route path="/strength/progress" component={StrengthProgress} />
              <Route path="/strength/exercises" component={StrengthExercises} />
              <Route path="/strength/workouts" component={StrengthWorkouts} />
              <Route path="/strength/muscles" component={StrengthMusclesRedirect} />
              <Route path="/strength" component={StrengthMuscles} />
              <Route path="/sleep" component={Sleep} />
              <Route path="/fitness/edit" component={FitnessEdit} />
              <Route path="/fitness/test/new" component={FitnessTestEditor} />
              <Route path="/fitness/test/:id" component={FitnessTestEditor} />
              <Route path="/fitness" component={Fitness} />
              <Route path="/training-load" component={TrainingLoad} />
              <Route path="/correlations" component={Correlations} />
              <Route path="/chart" component={Chart} />
              <Route path="/places" component={Places} />
              <Route path="/routes/:id" component={RouteDetailPage} />
              <Route path="/routes" component={RoutesPage} />
              <Route path="/segments/:id" component={SegmentDetailPage} />
              <Route path="/segments" component={SegmentsPage} />
              <Route path="/data-sources" component={DataSources} />
              <Route path="/data-sources/aurboda" component={AurbodaSource} />
              <Route path="/data-sources/android-app" component={AndroidAppSource} />
              <Route path="/data-sources/health-bridge" component={HealthBridgeSource} />
              <Route path="/data-sources/oura" component={OuraSource} />
              <Route path="/data-sources/garmin" component={GarminSource} />
              <Route path="/data-sources/strava" component={StravaSource} />
              <Route path="/data-sources/gravl" component={GravlSource} />
              <Route path="/data-sources/dropbox" component={DropboxSource} />
              <Route path="/data-sources/withings" component={WithingsSource} />
              <Route path="/data-sources/wahoo" component={WahooSource} />
              <Route path="/data-sources/activitywatch-desktop" component={ActivityWatchDesktopSource} />
              <Route path="/data-sources/activitywatch-android" component={ActivityWatchAndroidSource} />
              <Route path="/data-sources/rescue-time" component={RescueTimeSource} />
              <Route path="/data-sources/lastfm" component={LastFmSource} />
              <Route path="/data-sources/owntracks" component={OwnTracksSource} />
              <Route path="/data-sources/home-assistant" component={HomeAssistantSource} />
              <Route path="/data-sources/weather" component={WeatherSource} />
              <Route path="/data-sources/calendars" component={CalendarsSource} />
              <Route path="/data-sources/nextcloud" component={NextcloudSource} />
              <Route path="/data-sources/import" component={ImportIndex} />
              <Route path="/data-sources/import/cronometer" component={CronometerImport} />
              <Route path="/data-sources/import/:source" component={ArchiveImport} />
              <Route path="/activity-types" component={ActivityTypes} />
              <Route path="/metric-types" component={MetricTypes} />
              <Route path="/deduction-rules/:id" component={DeductionRuleDetail} />
              <Route path="/deduction-rules" component={DeductionRules} />
              <Route path="/screentime-categories/:id" component={CategoryDetail} />
              <Route path="/screentime-categories" component={ScreentimeCategories} />
              <Route path="/settings" component={Settings} />
              <Route path="/notifications" component={Notifications} />
              <Route path="/reminders" component={Reminders} />
              <Route path="/check-ins/new" component={CheckInEditor} />
              <Route path="/check-ins/:id/edit" component={CheckInEditor} />
              <Route path="/check-ins/:id" component={CheckInFill} />
              <Route path="/check-ins" component={CheckIns} />
              <Route path="/tests" component={Tests} />
              <Route path="/journal" component={Journal} />
              <Route path="/journal/:id" component={Journal} />
              <Route path="/people" component={People} />
              <Route path="/people/:id" component={People} />
              <Route path="/audit-log" component={AuditLog} />
              <Route path="/admin" component={AdminSettings} />
              <Route path="/admin/users" component={AdminUsers} />
              <Route path="/admin/users/:username" component={AdminUserDetail} />
              <Route path="/help" component={Help} />
              <Route path="/changelog" component={Changelog} />
              <Route default component={NotFound} />
            </Router>
          </ErrorBoundary>
        </PageMain>
        {!embedded && shouldShowSiteFooter(path, isLoggedIn) && <Footer />}
      </div>
      <MobileBottomBar />
      <ConfirmDialog />
    </>
  )
}

export function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <LocationProvider>
        <ErrorBoundary>
          <AppShell />
        </ErrorBoundary>
        <ReactQueryDevtools initialIsOpen={false} />
      </LocationProvider>
    </QueryClientProvider>
  )
}

axios.defaults.headers.common['X-Aurboda-Client'] = 'web'

separateAccounts(auth, queryClient, dropKept)
reloadStaleRestoredPages()
followOtherTabs()

// Before the interceptor that sends a request again once confirmed: every answer is reported as it came.
reportAnswers(axios, serverReach)
watchStyles()
watchConnection(serverReach)
keptQueries.follow(queryClient)
pageRenewal.follow(queryClient)
guardReplacing(axios, pageRenewal)
setStatusKeeper((ask) => keptQueries.withKept(['status'], ask))
serverReach.onBack(() => void refreshStatus())
lookAfterKept()
if (import.meta.env.PROD) keepShellOffline()

const checkSession = createSessionCheck({
  adopt: (state) => {
    auth.value = state
  },
  current: () => auth.value,
  embedded: isEmbedded,
  leave: leaveEndedSession,
  probe: async (token) =>
    (
      await axios.get(`${API_URL}/user/settings`, {
        headers: { Authorization: `Bearer ${token}` },
        validateStatus: () => true,
      })
    ).status,
  stored: storedAuth,
})

axios.interceptors.request.use(
  markSessionUser(() => auth.value),
  undefined,
  { synchronous: true },
)

const confirmRetry = createConfirmRetry({
  ask: askToConfirm,
  current: () => auth.value,
  embedded: isEmbedded,
  handBackToApp: handBackAuthToNative,
  resend: (config) => axios.request(config),
  store: (state) => {
    auth.value = state
  },
  stored: () => (isEmbedded() ? (readNativeAuth() ?? {}) : storedAuth()),
})

// A 402 means the account just turned read-only: refresh the plan so the banner says so.
// A 401 may mean the session was ended (a password change or reset elsewhere).
axios.interceptors.response.use(undefined, (error: unknown) => {
  const confirmed = confirmRetry(error)
  if (confirmed) return confirmed
  if (axios.isAxiosError(error) && error.response?.status === 402) {
    void queryClient.invalidateQueries({ queryKey: ['myPlan'] })
  }
  if (axios.isAxiosError(error) && error.response?.status === 401) {
    checkSession(error.config?.headers?.Authorization)
  }
  return Promise.reject(error)
})

const renewSession = createSessionRenewal({
  current: () => auth.value,
  embedded: isEmbedded,
  now: Date.now,
  request: renewSessionToken,
  store: (state) => {
    auth.value = state
  },
  stored: storedAuth,
})

// Runs at once, and again for a token that comes without a renewal time: a new sign-in.
auth.subscribe(({ token, token_renewed_at }) => {
  if (token && token_renewed_at === undefined) void renewSession()
})
void renewSession()
setInterval(() => void renewSession(), RENEWAL_CHECK_MS)
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') void renewSession()
})

render(<App />, document.getElementById('app')!)
