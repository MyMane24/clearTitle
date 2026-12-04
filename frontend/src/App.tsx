import { Navigate, Route, Routes, useParams } from 'react-router-dom';
import { HomePage } from './pages/HomePage';
import { LoginPage } from './pages/LoginPage';
import { PricingPage } from './pages/PricingPage';
import { HowItWorksPage } from './pages/HowItWorksPage';
import { OcrViewerPage } from './pages/OcrViewerPage';
import { ObservabilityPage } from './pages/ObservabilityPage';
import { RegressionPage } from './pages/RegressionPage';
import { AgentInstructionsPage } from './pages/AgentInstructionsPage';
import { ArchitecturePage } from './pages/ArchitecturePage';
import { ProviderKeysPage } from './pages/ProviderKeysPage';
import { VerificationDashboard } from './dashboard/VerificationDashboard';
import { ErrorBoundary } from './components/ErrorBoundary';

function LegacyOcrRedirect() {
  const { caseId } = useParams();
  return <Navigate to={caseId ? `/admin/ocr/${encodeURIComponent(caseId)}` : '/admin/ocr'} replace />;
}

export default function App() {
  return (
    <ErrorBoundary>
      <Routes>
        <Route path="/" element={<HomePage />} />
        <Route path="/login" element={<LoginPage />} />
        <Route path="/pricing" element={<PricingPage />} />
        <Route path="/how-it-works" element={<HowItWorksPage />} />
        <Route path="/app" element={<VerificationDashboard />} />
        <Route path="/admin/observability" element={<ObservabilityPage />} />
        <Route path="/admin/regressions" element={<RegressionPage />} />
        <Route path="/admin/instructions" element={<AgentInstructionsPage />} />
        <Route path="/admin/architecture" element={<ArchitecturePage />} />
        <Route path="/admin/provider-keys" element={<ProviderKeysPage />} />
        <Route path="/admin/ocr" element={<OcrViewerPage />} />
        <Route path="/admin/ocr/:caseId" element={<OcrViewerPage />} />
        <Route path="/ocr" element={<LegacyOcrRedirect />} />
        <Route path="/ocr/:caseId" element={<LegacyOcrRedirect />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </ErrorBoundary>
  );
}
