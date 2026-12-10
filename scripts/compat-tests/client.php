<?php
// Standalone PHP client (standard library curl, no external dependencies)

$baseUrl = rtrim($argc > 1 ? $argv[1] : 'http://localhost:4000', '/');
$allPass = true;

function pass_step($step) {
    echo "$step: PASS\n";
}

function fail_step($step, $err) {
    global $allPass;
    fwrite(STDERR, "$step: FAIL ($err)\n");
    $allPass = false;
}

function request($method, $url, $data = null) {
    $ch = curl_init($url);
    curl_setopt($ch, CURLOPT_CUSTOMREQUEST, $method);
    curl_setopt($ch, CURLOPT_RETURNTRANSFER, true);
    curl_setopt($ch, CURLOPT_HEADER, true);
    curl_setopt($ch, CURLOPT_TIMEOUT, 5);

    $headers = [];
    if ($data !== null) {
        curl_setopt($ch, CURLOPT_POSTFIELDS, $data);
        $headers[] = 'Content-Type: application/json';
    }
    if (!empty($headers)) {
        curl_setopt($ch, CURLOPT_HTTPHEADER, $headers);
    }

    $response = curl_exec($ch);
    if ($response === false) {
        $err = curl_error($ch);
        curl_close($ch);
        throw new Exception("cURL error: $err");
    }

    $status = curl_getinfo($ch, CURLINFO_HTTP_CODE);
    $headerSize = curl_getinfo($ch, CURLINFO_HEADER_SIZE);
    $rawHeaders = substr($response, 0, $headerSize);
    $body = substr($response, $headerSize);
    curl_close($ch);

    return ['status' => $status, 'headers' => $rawHeaders, 'body' => $body];
}

$createdId = null;

// 1. GET list
try {
    $res = request('GET', "$baseUrl/users");
    if ($res['status'] !== 200) throw new Exception("Expected 200, got {$res['status']}");
    if (stripos($res['headers'], 'application/json') === false) throw new Exception("Expected application/json header");
    if (stripos($res['headers'], 'Access-Control-Allow-Origin') === false) throw new Exception("Missing CORS header");
    $data = json_decode($res['body'], true);
    if (!is_array($data)) throw new Exception("Expected JSON array");
    pass_step("GET list");
} catch (Exception $e) {
    fail_step("GET list", $e->getMessage());
}

// 2. GET one
try {
    $res = request('GET', "$baseUrl/users/1");
    if ($res['status'] !== 200) throw new Exception("Expected 200, got {$res['status']}");
    $data = json_decode($res['body'], true);
    if (!is_array($data) || ($data['id'] ?? null) !== 1) throw new Exception("Expected id 1, got {$res['body']}");
    pass_step("GET one");
} catch (Exception $e) {
    fail_step("GET one", $e->getMessage());
}

// 3. POST new
try {
    $payload = [
        'name' => 'Rasmus Lerdorf',
        'email' => 'rasmus@example.com',
        'active' => true,
        'joinedAt' => '2026-01-01T00:00:00.000Z',
        'profile' => [
            'bio' => 'Creator of PHP',
            'website' => 'https://example.com/rasmus'
        ],
        'skills' => ['PHP', 'C']
    ];
    $res = request('POST', "$baseUrl/users", json_encode($payload));
    if ($res['status'] !== 201) throw new Exception("Expected 201, got {$res['status']}: {$res['body']}");
    $data = json_decode($res['body'], true);
    if (!isset($data['id']) || !is_int($data['id'])) throw new Exception("Expected integer id, got {$res['body']}");
    $createdId = $data['id'];
    pass_step("POST");
} catch (Exception $e) {
    fail_step("POST", $e->getMessage());
}

// 4. PATCH
if ($createdId !== null) {
    try {
        $patchData = json_encode(['name' => 'Rasmus Lerdorf (Senior)', 'active' => false]);
        $res = request('PATCH', "$baseUrl/users/$createdId", $patchData);
        if ($res['status'] !== 200) throw new Exception("Expected 200, got {$res['status']}");
        $data = json_decode($res['body'], true);
        if ($data['name'] !== 'Rasmus Lerdorf (Senior)' || $data['active'] !== false) {
            throw new Exception("Fields not updated: {$res['body']}");
        }
        pass_step("PATCH");
    } catch (Exception $e) {
        fail_step("PATCH", $e->getMessage());
    }
} else {
    fail_step("PATCH", "Skipped due to failed POST");
}

// 5. DELETE
if ($createdId !== null) {
    try {
        $res = request('DELETE', "$baseUrl/users/$createdId");
        if ($res['status'] !== 204) throw new Exception("Expected 204, got {$res['status']}");

        // Verify 404
        $check = request('GET', "$baseUrl/users/$createdId");
        if ($check['status'] !== 404) throw new Exception("Expected 404 after delete, got {$check['status']}");
        pass_step("DELETE");
    } catch (Exception $e) {
        fail_step("DELETE", $e->getMessage());
    }
} else {
    fail_step("DELETE", "Skipped due to failed POST");
}

echo "all pass: " . ($allPass ? "PASS\n" : "FAIL\n");
exit($allPass ? 0 : 1);
?>
