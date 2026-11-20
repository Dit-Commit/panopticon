package api

import (
	"log"
	"net/http"
	"strconv"
	"time"

	"github.com/Dit-Commit/panopticon/server/internal/contract"
	"github.com/Dit-Commit/panopticon/server/internal/dashboard"
)

// mcpServer is dashboard.schema.json#/$defs/mcp_server.
type mcpServer struct {
	Client        string `json:"client"`
	Name          string `json:"name"`
	Transport     string `json:"transport"`
	Target        string `json:"target"`
	EmployeeCount int    `json:"employee_count"`
	DeviceCount   int    `json:"device_count"`
	FirstSeen     string `json:"first_seen"`
	LastSeen      string `json:"last_seen"`
}

// maxMCPServers caps one GET /api/mcp-servers answer (contract).
const maxMCPServers = 500

// ListMCPServers is GET /api/mcp-servers?employee_id=&client=: the MCP servers the agents found
// in AI clients' config files, one row per client + name + transport + target, most widespread
// first. Built from mcp_server events, so it follows retention.
func (a *API) ListMCPServers(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	var args dashboard.Args
	where := "e.event_type = 'mcp_server'"
	if !a.showDemo(r.Context()) {
		where += " AND NOT e.is_demo"
	}
	if id := q.Get("employee_id"); id != "" {
		if !contract.IsUUID(id) {
			writeError(w, http.StatusBadRequest, "employee_id must be a UUID")
			return
		}
		where += " AND e.employee_id = " + args.Add(id) + "::uuid"
	}
	if c := q.Get("client"); c != "" {
		where += " AND e.mcp->>'client' = " + args.Add(c)
	}
	rows, err := a.DB.Query(r.Context(), `
		SELECT e.mcp->>'client', e.mcp->>'name', e.mcp->>'transport', e.mcp->>'target',
		       count(DISTINCT e.employee_id) AS employees, count(DISTINCT e.agent_id),
		       min(e.occurred_at), max(e.occurred_at) AS last
		FROM events e
		WHERE `+where+`
		GROUP BY 1, 2, 3, 4
		ORDER BY employees DESC, last DESC, 1, 2
		LIMIT `+strconv.Itoa(maxMCPServers), args.Values...)
	if err != nil {
		log.Printf("mcp-servers: %v", err)
		writeError(w, http.StatusInternalServerError, "internal error")
		return
	}
	defer rows.Close()
	out := []mcpServer{}
	for rows.Next() {
		var m mcpServer
		var first, last time.Time
		if err := rows.Scan(&m.Client, &m.Name, &m.Transport, &m.Target, &m.EmployeeCount, &m.DeviceCount,
			&first, &last); err != nil {
			log.Printf("mcp-servers: scan: %v", err)
			writeError(w, http.StatusInternalServerError, "internal error")
			return
		}
		m.FirstSeen, m.LastSeen = formatTime(first), formatTime(last)
		out = append(out, m)
	}
	if err := rows.Err(); err != nil {
		log.Printf("mcp-servers: %v", err)
		writeError(w, http.StatusInternalServerError, "internal error")
		return
	}
	writeJSON(w, http.StatusOK, out)
}
