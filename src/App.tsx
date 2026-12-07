import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { ProjectCreatePage } from './pages/ProjectCreatePage.tsx';
import { ProjectListPage } from './pages/ProjectListPage.tsx';
import { ProjectMapPage } from './pages/ProjectMapPage.tsx';

export function App() {
  return (
    <BrowserRouter>
      <Routes>
        <Route path="/" element={<ProjectListPage />} />
        <Route path="/projects/new" element={<ProjectCreatePage />} />
        <Route path="/projects/:id" element={<ProjectMapPage />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </BrowserRouter>
  );
}

export default App;
