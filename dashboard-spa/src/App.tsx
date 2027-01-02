import { createBrowserRouter, createRoutesFromElements, Route, RouterProvider } from 'react-router-dom';
import { Layout } from './components/Layout';
import { Today } from './pages/Today';
import { Projects } from './pages/Projects';
import { ProjectLayout } from './pages/ProjectLayout';
import { Kanban } from './pages/project/Kanban';
import { Subtasks } from './pages/project/Subtasks';
import { Decisions } from './pages/project/Decisions';
import { Drafts } from './pages/project/Drafts';
import { DeadEnds } from './pages/project/DeadEnds';
import { Notes } from './pages/project/Notes';
import { Plans } from './pages/project/Plans';
import { Context } from './pages/project/Context';
import { Timeline } from './pages/project/Timeline';
import { Analytics } from './pages/project/Analytics';
import { ProjectSessions } from './pages/project/Sessions';
import { AllSessions } from './pages/Sessions';
import { SessionDetail } from './pages/SessionDetail';
import { Settings } from './pages/Settings';
import { Approvals } from './pages/Approvals';
import { Learned } from './pages/Learned';
import { Conventions } from './pages/Conventions';
import { Push } from './pages/Push';
import { Inbox } from './pages/Inbox';
import { Plugins } from './pages/Plugins';
import { PluginPage } from './pages/PluginPage';
import { Telemetry } from './pages/Telemetry';
import { Unfiled } from './pages/Unfiled';
import { NotFound } from './pages/NotFound';
import { RouteError } from './pages/RouteError';
import { followTappedNotifications } from './lib/tapped-notification';

// A data router, so the root route can carry an errorElement: a page that
// throws while rendering shows RouteError instead of an empty screen.
const router = createBrowserRouter(
  createRoutesFromElements(
    <Route element={<Layout />} errorElement={<RouteError />}>
      <Route path="/" element={<Today />} />
      <Route path="/projects" element={<Projects />} />
      <Route path="/settings" element={<Settings />} />
      <Route path="/approvals" element={<Approvals />} />
      <Route path="/learned" element={<Learned />} />
      <Route path="/conventions" element={<Conventions />} />
      <Route path="/push" element={<Push />} />
      <Route path="/inbox" element={<Inbox />} />
      <Route path="/plugins" element={<Plugins />} />
      <Route path="/apps/:pageId" element={<PluginPage />} />
      <Route path="/telemetry" element={<Telemetry />} />
      <Route path="/sessions" element={<AllSessions />} />
      <Route path="/sessions/:sessionId" element={<SessionDetail />} />
      <Route path="/unfiled" element={<Unfiled />} />
      <Route path="/projects/:id" element={<ProjectLayout />}>
        <Route index element={<Kanban />} />
        <Route path="subtasks" element={<Subtasks />} />
        <Route path="decisions" element={<Decisions />} />
        <Route path="decision-drafts" element={<Drafts />} />
        <Route path="dead-ends" element={<DeadEnds />} />
        <Route path="notes" element={<Notes />} />
        <Route path="plans" element={<Plans />} />
        <Route path="context" element={<Context />} />
        <Route path="sessions" element={<ProjectSessions />} />
        <Route path="timeline" element={<Timeline />} />
        <Route path="analytics" element={<Analytics />} />
      </Route>
      <Route path="*" element={<NotFound />} />
    </Route>,
  ),
);

// Outside the components: once per page load, also while the shell still loads.
followTappedNotifications((path) => void router.navigate(path));

export function App() {
  return <RouterProvider router={router} />;
}
