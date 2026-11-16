// Package privacy holds the employee pseudonym, shared by the alert webhook and the dashboard
// (with login on, decision D4).
package privacy

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
)

// Pseudonym is "emp-" + the first 4 hex characters of HMAC-SHA256(hash key, employee id).
// hashKey is the deployment's HASH_KEY (64 hex characters); its bytes are the HMAC key.
// 65,536 values: two employees in a large company can collide; fine at demo scale.
func Pseudonym(hashKey, employeeID string) string {
	key, err := hex.DecodeString(hashKey)
	if err != nil {
		key = []byte(hashKey) // main only starts with a valid hex key
	}
	m := hmac.New(sha256.New, key)
	m.Write([]byte(employeeID))
	return "emp-" + hex.EncodeToString(m.Sum(nil))[:4]
}
