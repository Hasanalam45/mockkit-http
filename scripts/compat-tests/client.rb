#!/usr/bin/env ruby
# Standalone Ruby client (net/http standard library only, no external dependencies)
require 'net/http'
require 'json'
require 'uri'

base_url = (ARGV[0] || 'http://localhost:4000').chomp('/')
all_pass = true

def pass_step(step)
  puts "#{step}: PASS"
end

def fail_step(step, err)
  warn "#{step}: FAIL (#{err})"
  $all_pass = false
end

uri = URI.parse(base_url)
http = Net::HTTP.new(uri.host, uri.port)
http.read_timeout = 5

created_id = nil

# 1. GET list
begin
  req = Net::HTTP::Get.new('/users')
  res = http.request(req)
  raise "Expected 200, got #{res.code}" unless res.code == '200'
  ct = res['content-type'] || ''
  raise "Expected application/json header, got #{ct}" unless ct.include?('application/json')
  cors = res['access-control-allow-origin']
  raise "Missing CORS header" unless cors
  data = JSON.parse(res.body)
  raise "Expected JSON array" unless data.is_a?(Array)
  pass_step('GET list')
rescue => e
  fail_step('GET list', e.message)
end

# 2. GET one
begin
  req = Net::HTTP::Get.new('/users/1')
  res = http.request(req)
  raise "Expected 200, got #{res.code}" unless res.code == '200'
  data = JSON.parse(res.body)
  raise "Expected id 1, got #{data}" unless data['id'] == 1
  pass_step('GET one')
rescue => e
  fail_step('GET one', e.message)
end

# 3. POST new
begin
  payload = {
    name: 'Yukihiro Matsumoto',
    email: 'matz@example.com',
    active: true,
    joinedAt: '2026-01-01T00:00:00.000Z',
    profile: {
      bio: 'Creator of Ruby',
      website: 'https://example.com/matz'
    },
    skills: ['Ruby', 'C']
  }
  req = Net::HTTP::Post.new('/users', { 'Content-Type' => 'application/json' })
  req.body = JSON.generate(payload)
  res = http.request(req)
  raise "Expected 201, got #{res.code}: #{res.body}" unless res.code == '201'
  data = JSON.parse(res.body)
  created_id = data['id']
  raise "Expected integer id, got #{created_id}" unless created_id.is_a?(Integer)
  pass_step('POST')
rescue => e
  fail_step('POST', e.message)
end

# 4. PATCH
if created_id
  begin
    req = Net::HTTP::Patch.new("/users/#{created_id}", { 'Content-Type' => 'application/json' })
    req.body = JSON.generate({ name: 'Matz (Ruby Lead)', active: false })
    res = http.request(req)
    raise "Expected 200, got #{res.code}" unless res.code == '200'
    data = JSON.parse(res.body)
    raise "Fields not updated: #{data}" unless data['name'] == 'Matz (Ruby Lead)' && data['active'] == false
    pass_step('PATCH')
  rescue => e
    fail_step('PATCH', e.message)
  end
else
  fail_step('PATCH', 'Skipped due to failed POST')
end

# 5. DELETE
if created_id
  begin
    req = Net::HTTP::Delete.new("/users/#{created_id}")
    res = http.request(req)
    raise "Expected 204, got #{res.code}" unless res.code == '204'

    # Verify 404
    check = http.request(Net::HTTP::Get.new("/users/#{created_id}"))
    raise "Expected 404 after delete, got #{check.code}" unless check.code == '404'
    pass_step('DELETE')
  rescue => e
    fail_step('DELETE', e.message)
  end
else
  fail_step('DELETE', 'Skipped due to failed POST')
end

puts "all pass: #{all_pass ? 'PASS' : 'FAIL'}"
exit(all_pass ? 0 : 1)
