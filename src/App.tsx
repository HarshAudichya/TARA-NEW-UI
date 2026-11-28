import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { MissionControlLayout } from './components/layout/MissionControlLayout';
import { ActivityRecognitionPage } from './pages/ActivityRecognitionPage';
import { AlertsPage } from './pages/AlertsPage';
import { AnalyticsPage } from './pages/AnalyticsPage';
import { AuthPage } from './pages/AuthPage';
import { DashboardPage } from './pages/DashboardPage';
import { DatasetManagerPage } from './pages/DatasetManagerPage';
import { ExperimentsPage } from './pages/ExperimentsPage';
import { LandingPage } from './pages/LandingPage';
import { LiveMonitoringPage } from './pages/LiveMonitoringPage';
import { RecordingsPage } from './pages/RecordingsPage';
import { SettingsPage } from './pages/SettingsPage';
import { UsersPage } from './pages/UsersPage';
import { VerificationPage } from './pages/VerificationPage';
import { useTaraStore } from './store/useTaraStore';

function ProtectedOperationalShell() {
  const { token, user } = useTaraStore();
  if (!token || !user) {
    return <Navigate to="/auth" replace />;
  }
  return <MissionControlLayout />;
}

export default function App() {
  return (
    <BrowserRouter>
      <Routes>
        <Route path="/" element={<LandingPage />} />
        <Route path="/auth" element={<AuthPage />} />

        <Route element={<ProtectedOperationalShell />}>
          <Route path="/dashboard" element={<DashboardPage />} />
          <Route path="/monitoring" element={<LiveMonitoringPage />} />
          <Route path="/activities" element={<ActivityRecognitionPage />} />
          <Route path="/experiments" element={<ExperimentsPage />} />
          <Route path="/verification" element={<VerificationPage />} />
          <Route path="/alerts" element={<AlertsPage />} />
          <Route path="/recordings" element={<RecordingsPage />} />
          <Route path="/analytics" element={<AnalyticsPage />} />
          <Route path="/datasets" element={<DatasetManagerPage />} />
          <Route path="/settings" element={<SettingsPage />} />
          <Route path="/users" element={<UsersPage />} />
        </Route>

        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </BrowserRouter>
  );
}
