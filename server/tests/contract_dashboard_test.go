package tests

// P2 · Dashboard request bodies (internal/contract). Pure, no database.

import (
	"encoding/json"
	"strings"
	"testing"

	"github.com/Dit-Commit/panopticon/server/internal/contract"
)

func TestOptTellsAbsentNullAndValueApart(t *testing.T) {
	var body struct {
		A contract.Opt[string] `json:"a"`
		B contract.Opt[string] `json:"b"`
		C contract.Opt[string] `json:"c"`
	}
	if err := json.Unmarshal([]byte(`{"b": null, "c": "x"}`), &body); err != nil {
		t.Fatal(err)
	}
	if body.A.Set || !body.B.Set || body.B.Value != nil || !body.C.Set || *body.C.Value != "x" {
		t.Fatalf("absent=%+v null=%+v value=%+v", body.A, body.B, body.C)
	}
}

func decodeInto(t *testing.T, raw string, v any) {
	t.Helper()
	if err := json.Unmarshal([]byte(raw), v); err != nil {
		t.Fatalf("decode %s: %v", raw, err)
	}
}

func TestPolicyCreateRequestValidate(t *testing.T) {
	cases := map[string]struct {
		body    string
		wantErr bool
	}{
		"contract example":         {contractExample(t, "policy-create-request.json"), false},
		"department, only mode":    {`{"scope":"department","scope_id":"Finance","mode":"block"}`, false},
		"employee by id":           {`{"scope":"employee","scope_id":"6513270e-269e-4d37-b2a7-4de452e6b438"}`, false},
		"everything null":          {`{"scope":"department","scope_id":"Finance","mode":null,"dlp_categories":null}`, false},
		"default can't be created": {`{"scope":"default","scope_id":"x"}`, true},
		"employee by name":         {`{"scope":"employee","scope_id":"Maria"}`, true},
		"empty department":         {`{"scope":"department","scope_id":""}`, true},
		"bad mode":                 {`{"scope":"department","scope_id":"Finance","mode":"panic"}`, true},
		"bad fail_mode":            {`{"scope":"department","scope_id":"Finance","fail_mode":"maybe"}`, true},
		"old category":             {`{"scope":"department","scope_id":"Finance","dlp_categories":["national_id"]}`, true},
		"empty tool name":          {`{"scope":"department","scope_id":"Finance","blocked_ai_tools":[""]}`, true},
		"long coach message": {`{"scope":"department","scope_id":"Finance","coach_message":"` +
			strings.Repeat("x", 281) + `"}`, true},
	}
	for name, c := range cases {
		var r contract.PolicyCreateRequest
		decodeInto(t, c.body, &r)
		if err := r.Validate(); (err != nil) != c.wantErr {
			t.Errorf("%s: Validate() = %v, wantErr %v", name, err, c.wantErr)
		}
	}
}

func TestPolicyUpdateRequestValidate(t *testing.T) {
	full := `"mode":"block","fail_mode":"closed","allowed_ai_tools":[],"blocked_ai_tools":["DeepSeek"],` +
		`"dlp_categories":["iban"],"coach_message":"no"`
	cases := map[string]struct {
		body    string
		wantErr bool
	}{
		"contract example":            {contractExample(t, "policy-update-request.json"), false},
		"all fields":                  {`{"expected_version":3,` + full + `}`, false},
		"nulls mean inherit":          {`{"expected_version":3,"mode":null,"fail_mode":null,"allowed_ai_tools":null,"blocked_ai_tools":null,"dlp_categories":null,"coach_message":null}`, false},
		"approved_alternative absent": {`{"expected_version":3,` + full + `}`, false},
		"no expected_version":         {`{` + full + `}`, true},
		"missing mode key":            {`{"expected_version":3,"fail_mode":"closed","allowed_ai_tools":[],"blocked_ai_tools":[],"dlp_categories":[],"coach_message":"x"}`, true},
		"bad mode":                    {`{"expected_version":3,` + strings.Replace(full, `"block"`, `"panic"`, 1) + `}`, true},
	}
	for name, c := range cases {
		var r contract.PolicyUpdateRequest
		decodeInto(t, c.body, &r)
		if err := r.Validate(); (err != nil) != c.wantErr {
			t.Errorf("%s: Validate() = %v, wantErr %v", name, err, c.wantErr)
		}
	}
}

func TestMissingForDefault(t *testing.T) {
	var r contract.PolicyUpdateRequest
	decodeInto(t, `{"expected_version":1,"mode":"warn","fail_mode":"closed","allowed_ai_tools":[],"blocked_ai_tools":[],"dlp_categories":[],"coach_message":"x","approved_alternative":null}`, &r)
	if f := r.MissingForDefault(); f != "" {
		t.Fatalf("full default reported %s missing (approved_alternative may be null)", f)
	}
	decodeInto(t, `{"expected_version":1,"mode":"warn","fail_mode":"closed","allowed_ai_tools":[],"blocked_ai_tools":[],"dlp_categories":null,"coach_message":"x"}`, &r)
	if f := r.MissingForDefault(); f != "dlp_categories" {
		t.Fatalf("got %q, want dlp_categories", f)
	}
}

func TestAlertUpdateRequestValidate(t *testing.T) {
	cases := map[string]struct {
		body    string
		wantErr bool
	}{
		"contract example":  {contractExample(t, "alert-update-request.json"), false},
		"reopen":            {`{"status":"new"}`, false},
		"dismiss with note": {`{"status":"dismissed","note":"test data","reviewed_by":"analyst"}`, false},
		"bad status":        {`{"status":"closed"}`, true},
		"no status":         {`{"note":"x"}`, true},
		"note too long":     {`{"status":"reviewed","note":"` + strings.Repeat("x", 1001) + `"}`, true},
		"reviewer too long": {`{"status":"reviewed","reviewed_by":"` + strings.Repeat("x", 101) + `"}`, true},
	}
	for name, c := range cases {
		var r contract.AlertUpdateRequest
		decodeInto(t, c.body, &r)
		if err := r.Validate(); (err != nil) != c.wantErr {
			t.Errorf("%s: Validate() = %v, wantErr %v", name, err, c.wantErr)
		}
	}
}

func TestAIToolUpdateRequestValidate(t *testing.T) {
	cases := map[string]struct {
		body    string
		wantErr bool
	}{
		"contract example": {contractExample(t, "ai-tool-update-request.json"), false},
		"sanction only":    {`{"sanctioned":true}`, false},
		"domains":          {`{"domains":["chat.example.com"]}`, false},
		"empty body":       {`{}`, true},
		"attributes":       {`{"trains_on_data":false,"data_region":"eea","retention_days":0}`, false},
		"unknown values":   {`{"trains_on_data":null,"data_region":null,"retention_days":null}`, false},
		"bad region":       {`{"data_region":"mars"}`, true},
		"negative days":    {`{"retention_days":-1}`, true},
		"days too large":   {`{"retention_days":36501}`, true},
		"no domains":       {`{"domains":[]}`, true},
		"uppercase domain": {`{"domains":["Chat.Example.com"]}`, true},
		"domain with path": {`{"domains":["example.com/chat"]}`, true},
	}
	for name, c := range cases {
		var r contract.AIToolUpdateRequest
		decodeInto(t, c.body, &r)
		if err := r.Validate(); (err != nil) != c.wantErr {
			t.Errorf("%s: Validate() = %v, wantErr %v", name, err, c.wantErr)
		}
	}
}
