import { useEffect, useMemo, useRef, useState } from 'react';
import { Icon } from '../sentinel/icons';
import { DemoChip } from '../sentinel/presentation';
import { countOverrides, MODE_META, normalizeSearch } from './model';
import type { DepartmentSummary, EmployeeSummary, PolicyMode, PolicyRecord, ScopeSelection } from './types';

const MODE_ICON = {
  monitor: 'dot',
  warn: 'warning',
  redact: 'mask',
  block: 'stop',
} as const;

function ModePill({ mode }: { mode: PolicyMode | null | undefined }) {
  if (!mode) return null;
  const meta = MODE_META.find((m) => m.value === mode);
  if (!meta) return null;
  return (
    <span className="s-outcome p-mode-pill" data-outcome={meta.outcome}>
      <Icon name={MODE_ICON[mode]} />
      {meta.title}
    </span>
  );
}

export interface ScopeSidebarProps {
  policies: PolicyRecord[];
  departments: DepartmentSummary[];
  employees: EmployeeSummary[];
  employeesLoading?: boolean;
  selection: ScopeSelection;
  onSelect: (next: ScopeSelection) => void;
}

export function ScopeSidebar({
  policies,
  departments,
  employees,
  employeesLoading,
  selection,
  onSelect,
}: ScopeSidebarProps) {
  const [query, setQuery] = useState('');
  const empSectionRef = useRef<HTMLElement>(null);

  const defaultPolicy = useMemo(() => policies.find((p) => p.scope === 'default') ?? null, [policies]);

  const deptMap = useMemo(() => {
    const map = new Map<string, PolicyRecord>();
    for (const p of policies) {
      if (p.scope === 'department' && p.scope_id) map.set(p.scope_id, p);
    }
    return map;
  }, [policies]);

  const empPolicyMap = useMemo(() => {
    const map = new Map<string, PolicyRecord>();
    for (const p of policies) {
      if (p.scope === 'employee' && p.scope_id) map.set(p.scope_id, p);
    }
    return map;
  }, [policies]);

  // Merge /api/departments with any department policies that may not be in the list yet.
  const sortedDepartments = useMemo(() => {
    const merged = new Map<string, DepartmentSummary>();
    for (const d of departments) merged.set(d.name, d);
    for (const [name] of deptMap) {
      if (!merged.has(name)) merged.set(name, { name, employee_count: 0 });
    }
    return [...merged.values()].sort((a, b) => {
      // Keep non-demo departments first, then alphabetical.
      const aDemo = a.name.toLowerCase() === 'demo' ? 1 : 0;
      const bDemo = b.name.toLowerCase() === 'demo' ? 1 : 0;
      return aDemo - bDemo || a.name.localeCompare(b.name);
    });
  }, [departments, deptMap]);

  const totalEmployees = useMemo(
    () => sortedDepartments.reduce((sum, d) => sum + d.employee_count, 0),
    [sortedDepartments],
  );

  const employeeOverrides = useMemo(
    () =>
      policies
        .filter((p) => p.scope === 'employee' && p.scope_id)
        .map((p) => {
          const emp = employees.find((e) => e.id === p.scope_id);
          return {
            id: p.scope_id!,
            name: emp?.name ?? p.scope_name,
            department: emp?.department ?? '',
            email: emp?.email ?? null,
            policy: p,
          };
        }),
    [policies, employees],
  );

  const normalizedQuery = normalizeSearch(query);
  const matchingEmployees = useMemo(() => {
    if (!normalizedQuery) return [];
    return employees
      .filter((e) => {
        const hay = normalizeSearch(`${e.name} ${e.department} ${e.email ?? ''} ${e.os_username ?? ''}`);
        return hay.includes(normalizedQuery);
      })
      .slice(0, 12);
  }, [employees, normalizedQuery]);

  // Keep employee search results smoothly visible inside the scrollable sidebar when typing.
  useEffect(() => {
    if (!normalizedQuery) return;
    empSectionRef.current?.scrollIntoView({ block: 'nearest' });
  }, [normalizedQuery, matchingEmployees.length]);

  const isSelectedDept = (name: string) => selection.kind === 'department' && selection.department === name;
  const isSelectedEmp = (id: string) => selection.kind === 'employee' && selection.employeeId === id;

  return (
    <aside className="s-paper p-sidebar" aria-label="Policy scopes">
      <div className="p-sidebar-head">
        <h2>Scopes</h2>
        <p>Default applies to everyone; overrides narrow by department or employee.</p>
      </div>

      <nav className="p-sidebar-nav" aria-label="Choose policy scope">
        {/* Default */}
        <section className="p-scope-group" aria-labelledby="scope-group-default">
          <h3 id="scope-group-default" className="p-scope-group-title">
            Default
          </h3>
          <ul className="p-scope-list">
            <li>
              <button
                type="button"
                className="p-scope-item"
                aria-current={selection.kind === 'default' ? 'page' : undefined}
                onClick={() => onSelect({ kind: 'default' })}
              >
                <span className="p-scope-item-top">
                  <span className="p-scope-name">{defaultPolicy?.scope_name || 'Everyone'}</span>
                  <ModePill mode={defaultPolicy?.mode} />
                </span>
                <span className="p-scope-meta">
                  Org-wide baseline
                  {totalEmployees > 0 ? ` · ${totalEmployees} ${totalEmployees === 1 ? 'person' : 'people'}` : ''}
                  {defaultPolicy ? ` · v${defaultPolicy.version}` : ''}
                </span>
              </button>
            </li>
          </ul>
        </section>

        {/* Departments */}
        <section className="p-scope-group" aria-labelledby="scope-group-depts">
          <div className="p-scope-group-head">
            <h3 id="scope-group-depts" className="p-scope-group-title">
              Departments
            </h3>
            <span className="p-scope-count">{sortedDepartments.length}</span>
          </div>
          {sortedDepartments.length === 0 ? (
            <p className="p-scope-empty">No departments reported yet.</p>
          ) : (
            <ul className="p-scope-list">
              {sortedDepartments.map((dept) => {
                const rec = deptMap.get(dept.name) ?? null;
                const overrides = countOverrides(rec);
                const isDemoDept = dept.name.toLowerCase() === 'demo';
                return (
                  <li key={dept.name}>
                    <button
                      type="button"
                      className="p-scope-item"
                      aria-current={isSelectedDept(dept.name) ? 'page' : undefined}
                      onClick={() => onSelect({ kind: 'department', department: dept.name })}
                    >
                      <span className="p-scope-item-top">
                        <span className="p-scope-name">
                          {dept.name}
                          {isDemoDept && <DemoChip />}
                        </span>
                        {rec?.mode ? (
                          <ModePill mode={rec.mode} />
                        ) : overrides > 0 ? (
                          <span className="p-override-dot">{overrides} custom</span>
                        ) : (
                          <span className="p-inherit-tag">Inherits</span>
                        )}
                      </span>
                      <span className="p-scope-meta">
                        {dept.employee_count} {dept.employee_count === 1 ? 'employee' : 'employees'}
                        {rec ? ` · ${overrides} ${overrides === 1 ? 'override' : 'overrides'}` : ' · Follows Default'}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </section>

        {/* Employees */}
        <section ref={empSectionRef} className="p-scope-group" aria-labelledby="scope-group-employees">
          <div className="p-scope-group-head">
            <h3 id="scope-group-employees" className="p-scope-group-title">
              Employees
            </h3>
            {normalizedQuery ? (
              <span className="p-scope-count">
                {matchingEmployees.length} {matchingEmployees.length === 1 ? 'match' : 'matches'}
              </span>
            ) : (
              employeeOverrides.length > 0 && (
                <span className="p-scope-count" title="Employees with custom policy overrides">
                  {employeeOverrides.length} custom
                </span>
              )
            )}
          </div>

          <div className="p-emp-search-wrap">
            <label htmlFor="policy-employee-search" className="sr-only">
              Search employees by name, department, or email
            </label>
            <div className="s-search-field p-emp-search">
              <Icon name="search" />
              <input
                id="policy-employee-search"
                type="text"
                role="searchbox"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search employee…"
                autoComplete="off"
              />
              {query && (
                <button
                  type="button"
                  className="p-clear-search"
                  aria-label="Clear employee search"
                  onClick={() => setQuery('')}
                >
                  <Icon name="close" />
                </button>
              )}
            </div>
          </div>

          {normalizedQuery ? (
            matchingEmployees.length === 0 ? (
              <div className="p-scope-empty-box" role="status">
                <p>No employees match “{query.trim()}”.</p>
                <button type="button" className="s-text-button" onClick={() => setQuery('')}>
                  Clear search
                </button>
              </div>
            ) : (
              <ul className="p-scope-list" aria-label="Employee search results">
                {matchingEmployees.map((emp) => {
                  const rec = empPolicyMap.get(emp.id) ?? null;
                  const overrides = countOverrides(rec);
                  const isDemoEmp = emp.department.toLowerCase() === 'demo' || /^demo\b/i.test(emp.name);
                  return (
                    <li key={emp.id}>
                      <button
                        type="button"
                        className="p-scope-item"
                        aria-current={isSelectedEmp(emp.id) ? 'page' : undefined}
                        onClick={() =>
                          onSelect({
                            kind: 'employee',
                            employeeId: emp.id,
                            employeeName: emp.name,
                            department: emp.department,
                          })
                        }
                      >
                        <span className="p-scope-item-top">
                          <span className="p-scope-name">
                            {emp.name}
                            {isDemoEmp && <DemoChip />}
                          </span>
                          {rec?.mode ? (
                            <ModePill mode={rec.mode} />
                          ) : overrides > 0 ? (
                            <span className="p-override-dot">{overrides} custom</span>
                          ) : (
                            <span className="p-inherit-tag">Inherits</span>
                          )}
                        </span>
                        <span className="p-scope-meta">
                          {emp.department}
                          {rec ? ` · ${overrides} ${overrides === 1 ? 'override' : 'overrides'}` : ''}
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )
          ) : (
            <>
              {employeeOverrides.length > 0 && (
                <ul className="p-scope-list" aria-label="Employees with policy overrides">
                  {employeeOverrides.map((item) => {
                    const overrides = countOverrides(item.policy);
                    const isDemoEmp =
                      item.department.toLowerCase() === 'demo' || /^demo\b/i.test(item.name);
                    return (
                      <li key={item.id}>
                        <button
                          type="button"
                          className="p-scope-item"
                          aria-current={isSelectedEmp(item.id) ? 'page' : undefined}
                          onClick={() =>
                            onSelect({
                              kind: 'employee',
                              employeeId: item.id,
                              employeeName: item.name,
                              department: item.department || undefined,
                            })
                          }
                        >
                          <span className="p-scope-item-top">
                            <span className="p-scope-name">
                              {item.name}
                              {isDemoEmp && <DemoChip />}
                            </span>
                            {item.policy.mode ? (
                              <ModePill mode={item.policy.mode} />
                            ) : (
                              <span className="p-override-dot">{overrides} custom</span>
                            )}
                          </span>
                          <span className="p-scope-meta">
                            {item.department ? `${item.department} · ` : ''}
                            {overrides} {overrides === 1 ? 'override' : 'overrides'} · v{item.policy.version}
                          </span>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
              <p className="p-scope-hint">
                {employeesLoading
                  ? 'Loading employee directory…'
                  : `Type a name, email, or department to inspect or customize any of ${employees.length} employees.`}
              </p>
            </>
          )}
        </section>
      </nav>
    </aside>
  );
}
