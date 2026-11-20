import { Route, Routes } from 'react-router-dom';
import Endpoints from './Endpoints';
import Placeholder from './Placeholder';
import McpServers from './McpServers';
import Policies from './Policies';
import Logs from './Logs';
import Employees from './Employees';
import EmployeeDetail from './EmployeeDetail';

export default function SecondaryRoutes() {
  return <Routes>
    <Route path="logs" element={<Logs />} />
    <Route path="policies" element={<Policies />} />
    <Route path="endpoints" element={<Endpoints />} />
    <Route path="mcp-servers" element={<McpServers />} />
    <Route path="employees" element={<Employees />} />
    <Route path="employees/:id" element={<EmployeeDetail />} />
    <Route path="*" element={<Placeholder title="Page not found" />} />
  </Routes>;
}
