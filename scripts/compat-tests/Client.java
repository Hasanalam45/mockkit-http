// Standalone Java client (java.net.http.HttpClient, standard library only, Java 11+)
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.time.Duration;

public class Client {
    private static boolean allPass = true;

    private static void pass(String step) {
        System.out.println(step + ": PASS");
    }

    private static void fail(String step, String err) {
        System.err.println(step + ": FAIL (" + err + ")");
        allPass = false;
    }

    public static void main(String[] args) throws Exception {
        String baseUrl = args.length > 0 ? args[0] : "http://localhost:4000";
        if (baseUrl.endsWith("/")) {
            baseUrl = baseUrl.substring(0, baseUrl.length() - 1);
        }

        HttpClient client = HttpClient.newBuilder()
                .connectTimeout(Duration.ofSeconds(5))
                .build();

        Integer createdId = null;

        // 1. GET list
        try {
            HttpRequest req = HttpRequest.newBuilder()
                    .uri(URI.create(baseUrl + "/users"))
                    .GET()
                    .build();
            HttpResponse<String> resp = client.send(req, HttpResponse.BodyHandlers.ofString());
            if (resp.statusCode() != 200) throw new RuntimeException("Expected 200, got " + resp.statusCode());
            String ct = resp.headers().firstValue("content-type").orElse("");
            if (!ct.contains("application/json")) throw new RuntimeException("Expected application/json, got " + ct);
            if (resp.headers().firstValue("access-control-allow-origin").isEmpty()) {
                throw new RuntimeException("Missing CORS header");
            }
            String body = resp.body().trim();
            if (!body.startsWith("[") || !body.endsWith("]")) throw new RuntimeException("Expected JSON array");
            pass("GET list");
        } catch (Exception e) {
            fail("GET list", e.getMessage());
        }

        // 2. GET one
        try {
            HttpRequest req = HttpRequest.newBuilder()
                    .uri(URI.create(baseUrl + "/users/1"))
                    .GET()
                    .build();
            HttpResponse<String> resp = client.send(req, HttpResponse.BodyHandlers.ofString());
            if (resp.statusCode() != 200) throw new RuntimeException("Expected 200, got " + resp.statusCode());
            String body = resp.body().trim();
            if (!body.contains("\"id\":1") && !body.contains("\"id\": 1")) {
                throw new RuntimeException("Expected record with id 1, got " + body);
            }
            pass("GET one");
        } catch (Exception e) {
            fail("GET one", e.getMessage());
        }

        // 3. POST new
        try {
            String payload = "{"
                    + "\"name\":\"James Gosling\","
                    + "\"email\":\"james@example.com\","
                    + "\"active\":true,"
                    + "\"joinedAt\":\"2026-01-01T00:00:00.000Z\","
                    + "\"profile\":{\"bio\":\"Father of Java\",\"website\":\"https://example.com/james\"},"
                    + "\"skills\":[\"Java\",\"C++\"]"
                    + "}";
            HttpRequest req = HttpRequest.newBuilder()
                    .uri(URI.create(baseUrl + "/users"))
                    .header("Content-Type", "application/json")
                    .POST(HttpRequest.BodyPublishers.ofString(payload))
                    .build();
            HttpResponse<String> resp = client.send(req, HttpResponse.BodyHandlers.ofString());
            if (resp.statusCode() != 201) throw new RuntimeException("Expected 201, got " + resp.statusCode());
            String body = resp.body().trim();
            java.util.regex.Matcher m = java.util.regex.Pattern.compile("\"id\"\\s*:\\s*(\\d+)").matcher(body);
            if (!m.find()) throw new RuntimeException("Could not extract id from response: " + body);
            createdId = Integer.parseInt(m.group(1));
            pass("POST");
        } catch (Exception e) {
            fail("POST", e.getMessage());
        }

        // 4. PATCH
        if (createdId != null) {
            try {
                String patchPayload = "{\"name\":\"Dr. James Gosling\",\"active\":false}";
                HttpRequest req = HttpRequest.newBuilder()
                        .uri(URI.create(baseUrl + "/users/" + createdId))
                        .header("Content-Type", "application/json")
                        .method("PATCH", HttpRequest.BodyPublishers.ofString(patchPayload))
                        .build();
                HttpResponse<String> resp = client.send(req, HttpResponse.BodyHandlers.ofString());
                if (resp.statusCode() != 200) throw new RuntimeException("Expected 200, got " + resp.statusCode());
                String body = resp.body().trim();
                if (!body.contains("Dr. James Gosling") || !body.contains("\"active\":false")) {
                    throw new RuntimeException("Fields not updated: " + body);
                }
                pass("PATCH");
            } catch (Exception e) {
                fail("PATCH", e.getMessage());
            }
        } else {
            fail("PATCH", "Skipped due to failed POST");
        }

        // 5. DELETE
        if (createdId != null) {
            try {
                HttpRequest req = HttpRequest.newBuilder()
                        .uri(URI.create(baseUrl + "/users/" + createdId))
                        .DELETE()
                        .build();
                HttpResponse<String> resp = client.send(req, HttpResponse.BodyHandlers.ofString());
                if (resp.statusCode() != 204) throw new RuntimeException("Expected 204, got " + resp.statusCode());

                // Verify 404
                HttpRequest checkReq = HttpRequest.newBuilder()
                        .uri(URI.create(baseUrl + "/users/" + createdId))
                        .GET()
                        .build();
                HttpResponse<String> checkResp = client.send(checkReq, HttpResponse.BodyHandlers.ofString());
                if (checkResp.statusCode() != 404) {
                    throw new RuntimeException("Expected 404 after delete, got " + checkResp.statusCode());
                }
                pass("DELETE");
            } catch (Exception e) {
                fail("DELETE", e.getMessage());
            }
        } else {
            fail("DELETE", "Skipped due to failed POST");
        }

        System.out.println("all pass: " + (allPass ? "PASS" : "FAIL"));
        System.exit(allPass ? 0 : 1);
    }
}
