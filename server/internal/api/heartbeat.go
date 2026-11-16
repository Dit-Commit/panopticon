package api

import (
	"log"
	"net/http"
	"time"

	"github.com/Dit-Commit/panopticon/server/internal/contract"
)

type heartbeatResp struct {
	PolicyVersion int64  `json:"policy_version"`
	ServerTime    string `json:"server_time"`
}

// Heartbeat is POST /api/agents/{agent_id}/heartbeat: record that the sensor is alive and tell
// it the current policy version, so it re-pulls the policy when it's behind.
func (a *API) Heartbeat(w http.ResponseWriter, r *http.Request) {
	s := sensorFrom(r.Context())
	var req contract.HeartbeatRequest
	if err := decodeStrict(w, r, &req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid JSON: "+err.Error())
		return
	}
	if err := req.Validate(); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	detail := req.Detail
	if req.Status == "ok" {
		detail = nil // a healthy sensor has nothing to explain; clears an old degraded reason
	}
	if _, err := a.DB.Exec(r.Context(), `
		UPDATE agents SET status = $2, detail = $3, queue_depth = $4, last_seen = now(), silent_since = NULL
		WHERE id = $1`,
		s.ID, req.Status, detail, req.QueueDepth,
	); err != nil {
		log.Printf("heartbeat: update agent: %v", err)
		writeError(w, http.StatusInternalServerError, "internal error")
		return
	}
	v, err := a.policyVersion(r.Context(), s.EmployeeID)
	if err != nil {
		log.Printf("heartbeat: policy version: %v", err)
		writeError(w, http.StatusInternalServerError, "internal error")
		return
	}
	writeJSON(w, http.StatusOK, heartbeatResp{PolicyVersion: v, ServerTime: formatTime(time.Now())})
}
