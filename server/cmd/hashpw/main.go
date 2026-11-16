// hashpw prints a bcrypt hash for a dashboard user in DASHBOARD_USERS (.env):
//
//	cd server && go run ./cmd/hashpw          # then type the password and press Enter
//	echo -n 'secret' | go run ./cmd/hashpw     # or pipe it
//
// The password is read from stdin, never from the command line (shell history, ps).
package main

import (
	"bufio"
	"fmt"
	"os"
	"strings"

	"github.com/Dit-Commit/panopticon/server/internal/auth"
)

func main() {
	fmt.Fprint(os.Stderr, "password: ")
	line, err := bufio.NewReader(os.Stdin).ReadString('\n')
	if err != nil && line == "" {
		fmt.Fprintln(os.Stderr, "no password on stdin")
		os.Exit(1)
	}
	pw := strings.TrimRight(line, "\r\n")
	if pw == "" {
		fmt.Fprintln(os.Stderr, "empty password")
		os.Exit(1)
	}
	h, err := auth.HashPassword(pw)
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
	fmt.Println(h)
}
