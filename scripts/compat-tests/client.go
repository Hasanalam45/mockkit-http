// client.go - compatibility test client using Go standard library (net/http)
package main

import (
    "bytes"
    "encoding/json"
    "fmt"
    "io"
    "net/http"
    "os"
    "strings"
    "time"
)

var allPass = true

func pass(step string) {
    fmt.Printf("%s: PASS\n", step)
}

func fail(step string, err error) {
    fmt.Fprintf(os.Stderr, "%s: FAIL (%v)\n", step, err)
    allPass = false
}

func main() {
    baseURL := "http://localhost:4000"
    if len(os.Args) > 1 {
        baseURL = strings.TrimRight(os.Args[1], "/")
    }
    client := &http.Client{Timeout: 5 * time.Second}

    // 1. GET list
    func() {
        resp, err := client.Get(baseURL + "/users")
        if err != nil { fail("GET list", err); return }
        defer resp.Body.Close()
        if resp.StatusCode != http.StatusOK { fail("GET list", fmt.Errorf("expected 200, got %d", resp.StatusCode)); return }
        ct := resp.Header.Get("Content-Type")
        if !strings.Contains(ct, "application/json") { fail("GET list", fmt.Errorf("expected application/json, got %s", ct)); return }
        if resp.Header.Get("Access-Control-Allow-Origin") == "" { fail("GET list", fmt.Errorf("missing CORS header")); return }
        var list []interface{}
        if err := json.NewDecoder(resp.Body).Decode(&list); err != nil { fail("GET list", err); return }
        pass("GET list")
    }()

    // 2. GET one
    func() {
        resp, err := client.Get(baseURL + "/users/1")
        if err != nil { fail("GET one", err); return }
        defer resp.Body.Close()
        if resp.StatusCode != http.StatusOK { fail("GET one", fmt.Errorf("expected 200, got %d", resp.StatusCode)); return }
        var rec map[string]interface{}
        if err := json.NewDecoder(resp.Body).Decode(&rec); err != nil { fail("GET one", err); return }
        if id, ok := rec["id"].(float64); !ok || int64(id) != 1 { fail("GET one", fmt.Errorf("expected id 1, got %v", rec["id"])); return }
        pass("GET one")
    }()

    // 3. POST new
    var createdID int64 = -1
    func() {
        payload := map[string]interface{}{
            "name": "Rob Pike",
            "email": "rob@example.com",
            "active": true,
            "joinedAt": "2026-01-01T0000:00:00.000Z",
            "profile": map[string]string{"bio": "Co-designer of Go and UTF-8", "website": "https://example.com/rob"},
            "skills": []string{"Go", "Plan 9"},
        }
        body, _ := json.Marshal(payload)
        resp, err := client.Post(baseURL+"/users", "application/json", bytes.NewReader(body))
        if err != nil { fail("POST", err); return }
        defer resp.Body.Close()
        if resp.StatusCode != http.StatusCreated { fail("POST", fmt.Errorf("expected 201, got %d", resp.StatusCode)); return }
        var created map[string]interface{}
        if err := json.NewDecoder(resp.Body).Decode(&created); err != nil { fail("POST", err); return }
        if id, ok := created["id"].(float64); ok { createdID = int64(id); pass("POST") } else { fail("POST", fmt.Errorf("missing id in response")) }
    }()

    // 4. PATCH
    if createdID != -1 {
        func() {
            patch := []byte(`{"name":"Rob Pike (Commander)","active":false}`)
            req, err := http.NewRequest(http.MethodPatch, fmt.Sprintf("%s/users/%d", baseURL, createdID), bytes.NewReader(patch))
            if err != nil { fail("PATCH", err); return }
            req.Header.Set("Content-Type", "application/json")
            resp, err := client.Do(req)
            if err != nil { fail("PATCH", err); return }
            defer resp.Body.Close()
            if resp.StatusCode != http.StatusOK { fail("PATCH", fmt.Errorf("expected 200, got %d", resp.StatusCode)); return }
            var upd map[string]interface{}
            if err := json.NewDecoder(resp.Body).Decode(&upd); err != nil { fail("PATCH", err); return }
            if upd["name"] == "Rob Pike (Commander)" && upd["active"].(bool) == false { pass("PATCH") } else { fail("PATCH", fmt.Errorf("fields not updated: %v", upd)) }
        }()
    } else { fail("PATCH", fmt.Errorf("skipped due to failed POST")) }

    // 5. DELETE
    if createdID != -1 {
        func() {
            req, err := http.NewRequest(http.MethodDelete, fmt.Sprintf("%s/users/%d", baseURL, createdID), nil)
            if err != nil { fail("DELETE", err); return }
            resp, err := client.Do(req)
            if err != nil { fail("DELETE", err); return }
            defer resp.Body.Close()
            if resp.StatusCode != http.StatusNoContent { fail("DELETE", fmt.Errorf("expected 204, got %d", resp.StatusCode)); return }
            // verify 404
            check, err := client.Get(fmt.Sprintf("%s/users/%d", baseURL, createdID))
            if err != nil { fail("DELETE", err); return }
            defer check.Body.Close()
            if check.StatusCode != http.StatusNotFound { fail("DELETE", fmt.Errorf("expected 404 after delete, got %d", check.StatusCode)); return }
            pass("DELETE")
        }()
    } else { fail("DELETE", fmt.Errorf("skipped due to failed POST")) }

    if allPass { fmt.Println("all pass: PASS"); os.Exit(0) } else { fmt.Println("all pass: FAIL"); os.Exit(1) }
}
