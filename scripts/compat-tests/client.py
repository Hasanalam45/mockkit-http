#!/usr/bin/env python3
"""Standalone Python client (standard library urllib only, no external dependencies)."""
import json
import sys
import urllib.error
import urllib.request

base_url = (sys.argv[1] if len(sys.argv) > 1 else 'http://localhost:4000').rstrip('/')
all_pass = True


def pass_step(step):
    print(f"{step}: PASS")


def fail_step(step, err):
    global all_pass
    print(f"{step}: FAIL ({err})", file=sys.stderr)
    all_pass = False


def main():
    global all_pass
    created_id = None

    # 1. GET list
    try:
        req = urllib.request.Request(f"{base_url}/users", method='GET')
        with urllib.request.urlopen(req) as resp:
            status = resp.status
            if status != 200:
                raise ValueError(f"Expected 200, got {status}")
            ct = resp.headers.get('Content-Type', '')
            if 'application/json' not in ct:
                raise ValueError(f"Expected application/json, got {ct}")
            cors = resp.headers.get('Access-Control-Allow-Origin')
            if not cors:
                raise ValueError("Missing CORS header")
            body = json.loads(resp.read().decode('utf-8'))
            if not isinstance(body, list):
                raise ValueError("Expected JSON array")
            pass_step("GET list")
    except Exception as e:
        fail_step("GET list", e)

    # 2. GET one
    try:
        req = urllib.request.Request(f"{base_url}/users/1", method='GET')
        with urllib.request.urlopen(req) as resp:
            status = resp.status
            if status != 200:
                raise ValueError(f"Expected 200, got {status}")
            body = json.loads(resp.read().decode('utf-8'))
            if not isinstance(body, dict) or body.get('id') != 1:
                raise ValueError(f"Expected record with id 1, got {body}")
            pass_step("GET one")
    except Exception as e:
        fail_step("GET one", e)

    # 3. POST new
    try:
        payload = {
            "name": "Guido van Rossum",
            "email": "guido@example.com",
            "active": True,
            "joinedAt": "2026-01-01T00:00:00.000Z",
            "profile": {
                "bio": "Benevolent Dictator For Life",
                "website": "https://example.com/guido"
            },
            "skills": ["Python", "C"]
        }
        data = json.dumps(payload).encode('utf-8')
        req = urllib.request.Request(
            f"{base_url}/users",
            data=data,
            headers={'Content-Type': 'application/json'},
            method='POST'
        )
        with urllib.request.urlopen(req) as resp:
            status = resp.status
            if status != 201:
                raise ValueError(f"Expected 201, got {status}")
            body = json.loads(resp.read().decode('utf-8'))
            created_id = body.get('id')
            if not isinstance(created_id, int):
                raise ValueError(f"Expected integer id, got {created_id}")
            pass_step("POST")
    except Exception as e:
        fail_step("POST", e)

    # 4. PATCH
    if created_id is not None:
        try:
            patch_data = json.dumps({"name": "Guido van Rossum (Fellow)", "active": False}).encode('utf-8')
            req = urllib.request.Request(
                f"{base_url}/users/{created_id}",
                data=patch_data,
                headers={'Content-Type': 'application/json'},
                method='PATCH'
            )
            with urllib.request.urlopen(req) as resp:
                status = resp.status
                if status != 200:
                    raise ValueError(f"Expected 200, got {status}")
                body = json.loads(resp.read().decode('utf-8'))
                if body.get('name') != "Guido van Rossum (Fellow)" or body.get('active') is not False:
                    raise ValueError(f"Fields not updated correctly: {body}")
                pass_step("PATCH")
        except Exception as e:
            fail_step("PATCH", e)
    else:
        fail_step("PATCH", "Skipped due to failed POST")

    # 5. DELETE
    if created_id is not None:
        try:
            req = urllib.request.Request(f"{base_url}/users/{created_id}", method='DELETE')
            with urllib.request.urlopen(req) as resp:
                status = resp.status
                if status != 204:
                    raise ValueError(f"Expected 204, got {status}")

            # Verify 404
            check_req = urllib.request.Request(f"{base_url}/users/{created_id}", method='GET')
            try:
                urllib.request.urlopen(check_req)
                raise ValueError("Expected 404 Not Found, got 200")
            except urllib.error.HTTPError as he:
                if he.code != 404:
                    raise ValueError(f"Expected 404, got {he.code}")
            pass_step("DELETE")
        except Exception as e:
            fail_step("DELETE", e)
    else:
        fail_step("DELETE", "Skipped due to failed POST")

    print(f"all pass: {'PASS' if all_pass else 'FAIL'}")
    sys.exit(0 if all_pass else 1)


if __name__ == '__main__':
    main()
