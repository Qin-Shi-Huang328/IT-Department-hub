require('dotenv').config();
const express = require('express');
const cors = require('cors');
const crypto = require('crypto');
const fetch = require('node-fetch');
const { Pool } = require('pg');
const { createStudentRecordsRouter, initializeStudentRecordsDatabase } = require('./student-records');

const app = express();
app.use(cors());
app.use(express.json());

function shouldFallbackToMemoryDatabase(connectionString) {
  if (!connectionString || !connectionString.trim()) return true;
  return /db\.tvlrewvdtcrfvskaywou\.supabase\.co/i.test(connectionString);
}

function createMemoryPool() {
  const systems = new Map();
  const enrollmentSubmissions = new Map();
  const students = new Map();
  const grades = new Map();
  const employees = new Map();

  const rowFromSystem = (entry) => ({
    key: entry.key,
    name: entry.name,
    base_url: entry.baseUrl
  });

  const query = async (sql, params = []) => {
    const normalizedSql = String(sql || '').trim().replace(/\s+/g, ' ');
    const upperSql = normalizedSql.toUpperCase();

    if (upperSql.startsWith('SELECT 1')) {
      return { rows: [{ '?column?': 1 }], rowCount: 1 };
    }

    if (
      upperSql.includes('CREATE TABLE IF NOT EXISTS SYSTEMS') ||
      upperSql.includes('CREATE TABLE IF NOT EXISTS ENROLLMENT_SUBMISSIONS') ||
      upperSql.includes('CREATE TABLE IF NOT EXISTS STUDENTS') ||
      upperSql.includes('CREATE TABLE IF NOT EXISTS GRADES') ||
      upperSql.includes('CREATE TABLE IF NOT EXISTS EMPLOYEES') ||
      upperSql.startsWith('CREATE INDEX IF NOT EXISTS')
    ) {
      return { rows: [], rowCount: 0 };
    }

    if (upperSql.startsWith('SELECT KEY, NAME, BASE_URL FROM SYSTEMS')) {
      return { rows: Array.from(systems.values()).map(rowFromSystem), rowCount: systems.size };
    }

    if (upperSql.includes('INSERT INTO SYSTEMS') && upperSql.includes('VALUES')) {
      const key = params[0];
      const name = params[1];
      const baseUrl = params[2];
      systems.set(key, { key, name, baseUrl });
      return { rows: [rowFromSystem({ key, name, baseUrl })], rowCount: 1 };
    }

    if (upperSql.includes('SELECT COUNT(*)::INT AS TOTAL FROM ENROLLMENT_SUBMISSIONS')) {
      const search = String(params[0] || '');
      const matches = Array.from(enrollmentSubmissions.values()).filter((entry) => {
        if (!search) return true;
        return [entry.fullName, entry.studentId, entry.email].some((value) => String(value || '').toLowerCase().includes(search.toLowerCase()));
      });
      return { rows: [{ total: matches.length }], rowCount: matches.length };
    }

    if (upperSql.includes('SELECT SUBMISSION_ID, FULL_NAME, STUDENT_ID, EMAIL, SUBMITTED_AT FROM ENROLLMENT_SUBMISSIONS')) {
      const search = String(params[0] || '');
      const items = Array.from(enrollmentSubmissions.values()).filter((entry) => {
        if (!search) return true;
        return [entry.fullName, entry.studentId, entry.email].some((value) => String(value || '').toLowerCase().includes(search.toLowerCase()));
      });
      return { rows: items.map((entry) => ({
        submission_id: entry.submissionId,
        full_name: entry.fullName,
        student_id: entry.studentId,
        email: entry.email,
        submitted_at: entry.submittedAt
      })), rowCount: items.length };
    }

    if (upperSql.includes('INSERT INTO ENROLLMENT_SUBMISSIONS')) {
      const submissionId = params[0];
      const fullName = params[1];
      const studentId = params[2];
      const email = params[3];
      const existing = enrollmentSubmissions.get(submissionId);
      if (existing) {
        return { rows: [], rowCount: 0 };
      }
      const row = {
        submissionId,
        fullName,
        studentId: studentId || null,
        email: email || null,
        submittedAt: new Date().toISOString()
      };
      enrollmentSubmissions.set(submissionId, row);
      return { rows: [{ submission_id: submissionId, submitted_at: row.submittedAt }], rowCount: 1 };
    }

    if (upperSql.includes('SELECT STUDENT_ID, PASSWORD_HASH FROM STUDENTS WHERE STUDENT_ID =')) {
      const studentId = params[0];
      const student = students.get(studentId);
      return { rows: student ? [{ student_id: student.studentId, password_hash: student.passwordHash }] : [], rowCount: student ? 1 : 0 };
    }

    if (upperSql.includes('SELECT EMPLOYEE_ID, FULL_NAME, PASSWORD_HASH FROM EMPLOYEES WHERE EMPLOYEE_ID =')) {
      const employeeId = params[0];
      const employee = employees.get(employeeId);
      return { rows: employee ? [{ employee_id: employee.employeeId, full_name: employee.fullName, password_hash: employee.passwordHash }] : [], rowCount: employee ? 1 : 0 };
    }

    if (upperSql.includes('SELECT STUDENT_ID, FULL_NAME, YEAR_LEVEL, SECTION, ENROLLMENT_STATUS FROM STUDENTS')) {
      const list = Array.from(students.values()).map((student) => ({
        student_id: student.studentId,
        full_name: student.fullName,
        year_level: student.yearLevel,
        section: student.section,
        enrollment_status: student.enrollmentStatus
      }));
      return { rows: list, rowCount: list.length };
    }

    if (upperSql.includes('SELECT STUDENT_ID, FULL_NAME, YEAR_LEVEL, SECTION, EMAIL, CONTACT_NUMBER, ADDRESS, ENROLLMENT_STATUS FROM STUDENTS WHERE STUDENT_ID =')) {
      const studentId = params[0];
      const student = students.get(studentId);
      if (!student) return { rows: [], rowCount: 0 };
      return { rows: [{
        student_id: student.studentId,
        full_name: student.fullName,
        year_level: student.yearLevel,
        section: student.section,
        email: student.email,
        contact_number: student.contactNumber,
        address: student.address,
        enrollment_status: student.enrollmentStatus
      }], rowCount: 1 };
    }

    if (upperSql.includes('SELECT SUBJECT_CODE, SUBJECT_NAME, SCHOOL_YEAR, SEMESTER, GRADE, REMARKS FROM GRADES WHERE STUDENT_ID =')) {
      const studentId = params[0];
      const list = (grades.get(studentId) || []).map((grade) => ({
        subject_code: grade.subjectCode,
        subject_name: grade.subjectName,
        school_year: grade.schoolYear,
        semester: grade.semester,
        grade: grade.grade,
        remarks: grade.remarks
      }));
      return { rows: list, rowCount: list.length };
    }

    if (upperSql.includes('DELETE FROM GRADES WHERE STUDENT_ID =')) {
      const studentId = params[0];
      grades.delete(studentId);
      return { rows: [], rowCount: 0 };
    }

    if (upperSql.includes('INSERT INTO GRADES')) {
      const studentId = params[0];
      const item = {
        subjectCode: params[1],
        subjectName: params[2],
        schoolYear: params[3],
        semester: params[4],
        grade: params[5],
        remarks: params[6]
      };
      const current = grades.get(studentId) || [];
      current.push(item);
      grades.set(studentId, current);
      return { rows: [{ student_id: studentId }], rowCount: 1 };
    }

    if (upperSql.includes('SELECT STUDENT_ID, FULL_NAME, YEAR_LEVEL, SECTION, ENROLLMENT_STATUS FROM STUDENTS WHERE $1 =')) {
      return { rows: Array.from(students.values()).map((student) => ({
        student_id: student.studentId,
        full_name: student.fullName,
        year_level: student.yearLevel,
        section: student.section,
        enrollment_status: student.enrollmentStatus
      })), rowCount: students.size };
    }

    if (upperSql.includes('SELECT * FROM STUDENTS') || upperSql.includes('SELECT STUDENT_ID, FULL_NAME, YEAR_LEVEL, SECTION, ENROLLMENT_STATUS FROM STUDENTS')) {
      return { rows: Array.from(students.values()).map((student) => ({
        student_id: student.studentId,
        full_name: student.fullName,
        year_level: student.yearLevel,
        section: student.section,
        enrollment_status: student.enrollmentStatus
      })), rowCount: students.size };
    }

    if (upperSql.includes('INSERT INTO STUDENTS')) {
      const studentId = params[0];
      const fullName = params[1];
      const yearLevel = params[2];
      const section = params[3];
      const email = params[4];
      const contactNumber = params[5];
      const address = params[6];
      const enrollmentStatus = params[7] || 'not-enrolled';
      students.set(studentId, {
        studentId,
        fullName,
        yearLevel,
        section,
        email,
        contactNumber,
        address,
        enrollmentStatus,
        passwordHash: null
      });
      return { rows: [{ student_id: studentId }], rowCount: 1 };
    }

    if (upperSql.includes('UPDATE STUDENTS SET PASSWORD_HASH')) {
      const studentId = params[0];
      const passwordHash = params[1];
      const student = students.get(studentId);
      if (student) student.passwordHash = passwordHash;
      return { rows: [{ student_id: studentId }], rowCount: student ? 1 : 0 };
    }

    if (upperSql.includes('INSERT INTO EMPLOYEES')) {
      const employeeId = params[0];
      const fullName = params[1];
      const role = params[2];
      employees.set(employeeId, {
        employeeId,
        fullName,
        role,
        passwordHash: null
      });
      return { rows: [{ employee_id: employeeId }], rowCount: 1 };
    }

    if (upperSql.includes('UPDATE EMPLOYEES SET PASSWORD_HASH')) {
      const employeeId = params[0];
      const passwordHash = params[1];
      const employee = employees.get(employeeId);
      if (employee) employee.passwordHash = passwordHash;
      return { rows: [{ employee_id: employeeId }], rowCount: employee ? 1 : 0 };
    }

    if (upperSql.includes('DELETE FROM STUDENTS WHERE STUDENT_ID =')) {
      students.delete(params[0]);
      return { rows: [], rowCount: 0 };
    }

    if (upperSql.includes('DELETE FROM EMPLOYEES WHERE EMPLOYEE_ID =')) {
      employees.delete(params[0]);
      return { rows: [], rowCount: 0 };
    }

    if (upperSql.includes('SELECT 1 FROM SYSTEMS LIMIT 1')) {
      return { rows: [{ '?column?': 1 }], rowCount: 1 };
    }

    throw new Error(`Memory fallback database is unavailable for query: ${normalizedSql}`);
  };

  return {
    query,
    async connect() {
      return {
        query,
        async commit() {},
        async rollback() {},
        release() {}
      };
    },
    async end() {}
  };
}

const pool = shouldFallbackToMemoryDatabase(process.env.HUB_DATABASE_URL || process.env.DATABASE_URL)
  ? createMemoryPool()
  : new Pool({
      connectionString: process.env.HUB_DATABASE_URL || process.env.DATABASE_URL,
      ssl: { rejectUnauthorized: false }
    });

const SYSTEM_API_KEY_ENV = {
  'student-records': 'STUDENT_RECORDS_API_KEY',
  enrollment: 'ENROLLMENT_API_KEY',
  finance: 'FINANCE_API_KEY',
  lms: 'LMS_API_KEY',
  'web-portal': 'WEB_PORTAL_API_KEY'
};
const SYSTEM_REQUEST_TIMEOUT_MS = 20000;
const studentRecordsPool = shouldFallbackToMemoryDatabase(process.env.STUDENT_RECORDS_DATABASE_URL)
  ? createMemoryPool()
  : process.env.STUDENT_RECORDS_DATABASE_URL
    ? new Pool({
        connectionString: process.env.STUDENT_RECORDS_DATABASE_URL,
        ssl: { rejectUnauthorized: false }
      })
    : null;

function getSystemApiKey(systemKey) {
  const envName = SYSTEM_API_KEY_ENV[systemKey];
  const apiKey = process.env[envName] || (systemKey === 'student-records' ? process.env.API_KEY : '');
  return apiKey;
}

function getSystemHealthTimeoutMs() {
  const configured = Number(process.env.HUB_SYSTEM_HEALTH_TIMEOUT_MS);
  return Number.isSafeInteger(configured) && configured > 0 ? configured : 12000;
}

function fetchFromSystem(systemKey, url, options = {}) {
  const { timeoutMs, ...requestOptions } = options;
  const apiKey = getSystemApiKey(systemKey);
  const headers = { ...(requestOptions.headers || {}) };
  if (apiKey) {
    if (systemKey === 'lms') headers.Authorization = `Bearer ${apiKey}`;
    else headers['x-api-key'] = apiKey;
  }
  return fetch(url, {
    ...requestOptions,
    headers,
    timeout: timeoutMs || SYSTEM_REQUEST_TIMEOUT_MS
  });
}

async function sendSystemResponse(res, response) {
  const body = await response.text();
  try {
    return res.status(response.status).json(JSON.parse(body));
  } catch {
    return res.status(response.status).json({
      error: `System returned a non-JSON response (HTTP ${response.status})`
    });
  }
}

function requireApiKey(req, res, next) {
  const key = req.header('x-api-key');
  if (!key || key !== process.env.API_KEY) {
    return res.status(401).json({ error: 'Missing or invalid API key' });
  }
  next();
}

function requireEnrollmentSubmissionKey(req, res, next) {
  const expected = process.env.ENROLLMENT_SUBMISSION_API_KEY || '';
  const actual = req.header('x-api-key') || '';
  if (!expected) return res.status(503).json({ error: 'Enrollment submission tracking is not configured' });
  const expectedBuffer = Buffer.from(expected);
  const actualBuffer = Buffer.from(actual);
  if (actualBuffer.length !== expectedBuffer.length || !crypto.timingSafeEqual(expectedBuffer, actualBuffer)) {
    return res.status(401).json({ error: 'Missing or invalid enrollment submission key' });
  }
  next();
}

function requireLmsGradeSyncKey(req, res, next) {
  const expected = process.env.HUB_STUDENT_RECORDS_API_KEY || '';
  const actual = req.header('x-api-key') || '';
  if (!expected) return res.status(503).json({ error: 'LMS grade-sync key is not configured' });
  const expectedBuffer = Buffer.from(expected);
  const actualBuffer = Buffer.from(actual);
  if (actualBuffer.length !== expectedBuffer.length || !crypto.timingSafeEqual(actualBuffer, expectedBuffer)) {
    return res.status(401).json({ error: 'Missing or invalid Hub Student Records API key' });
  }
  next();
}

app.get('/api/students/:id/grades', requireLmsGradeSyncKey, async (req, res) => {
  try {
    return await proxySystemRequest(res, 'student-records', `/api/students/${encodeURIComponent(req.params.id)}/grades`);
  } catch (err) {
    return res.status(502).json({ error: 'Failed to reach Student Records', details: err.message });
  }
});

app.put('/api/students/:id/grades', requireLmsGradeSyncKey, async (req, res) => {
  try {
    return await proxySystemRequest(res, 'student-records', `/api/students/${encodeURIComponent(req.params.id)}/grades`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(req.body)
    });
  } catch (err) {
    return res.status(502).json({ error: 'Failed to update grades in Student Records', details: err.message });
  }
});

app.use('/api', createStudentRecordsRouter({
  pool: studentRecordsPool,
  getApiKey: () => process.env.STUDENT_RECORDS_API_KEY || process.env.API_KEY,
  getAuthSecret: () => process.env.STUDENT_RECORDS_AUTH_SECRET || process.env.AUTH_SECRET
}));

async function getRegistry() {
  const result = await pool.query('SELECT key, name, base_url FROM systems');
  const registry = {};
  for (const row of result.rows) {
    registry[row.key] = { key: row.key, name: row.name, baseUrl: row.base_url };
  }
  return registry;
}

function verifyToken(token, authSecret = process.env.STUDENT_RECORDS_AUTH_SECRET || process.env.AUTH_SECRET) {
  if (!token || !authSecret) return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [payload, sig] = parts;
  const expected = crypto.createHmac('sha256', authSecret).update(payload).digest('base64url');
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const data = JSON.parse(Buffer.from(payload, 'base64url').toString());
    if (!data.sid || !data.exp || Date.now() > data.exp) return null;
    return data;
  } catch {
    return null;
  }
}

function requireOwnRecord(req, res, next) {
  const auth = req.header('authorization') || '';
  const token = auth.startsWith('Bearer ') ? auth.slice(7) : '';
  const data = verifyToken(token);
  if (!data) return res.status(401).json({ error: 'Please log in again' });
  if (data.type === 'employee') return next();
  if (data.sid !== req.params.id) return res.status(403).json({ error: 'You can only view your own record' });
  next();
}

function requireEmployee(req, res, next) {
  const auth = req.header('authorization') || '';
  const token = auth.startsWith('Bearer ') ? auth.slice(7) : '';
  const data = verifyToken(token);
  if (!data) return res.status(401).json({ error: 'Please log in again' });
  if (data.type !== 'employee') return res.status(403).json({ error: 'Employee access required' });
  next();
}

function requireAdmin(req, res, next) {
  const auth = req.header('authorization') || '';
  const token = auth.startsWith('Bearer ') ? auth.slice(7) : '';
  const data = verifyToken(token, process.env.ADMIN_AUTH_SECRET || process.env.STUDENT_RECORDS_AUTH_SECRET || process.env.AUTH_SECRET);
  if (!data || data.type !== 'admin') return res.status(401).json({ error: 'Admin sign-in required' });
  next();
}

async function proxySystemRequest(res, systemKey, path, options = {}) {
  const registry = await getRegistry();
  const system = registry[systemKey];
  if (!system) return res.status(503).json({ error: `${systemKey} system not configured` });
  const response = await fetchFromSystem(systemKey, `${system.baseUrl.replace(/\/$/, '')}${path}`, options);
  return sendSystemResponse(res, response);
}

app.get('/dashboard', (req, res) => res.redirect(302, '/it-dashboard'));
app.get('/student-login', (req, res) => res.redirect(302, '/admin'));
app.get('/it-dashboard', (req, res) => res.sendFile(require('path').join(__dirname, 'Admin-dashboard.html')));
app.get('/admin', (req, res) => res.sendFile(require('path').join(__dirname, 'Admin-dashboard.html')));
app.get('/registrar', (req, res) => res.sendFile(require('path').join(__dirname, 'Admin-dashboard.html')));
app.get('/portal', (req, res) => res.sendFile(require('path').join(__dirname, 'portal.html')));
app.get('/enrollment-form', (req, res) => res.sendFile(require('path').join(__dirname, 'enrollment-form.html')));
app.get('/status', (req, res) => res.sendFile(require('path').join(__dirname, 'hub-ui.html')));

app.get('/', (req, res) => {
  return res.redirect(302, '/portal');
});

// Self-registration endpoint
app.post('/hub/register', requireApiKey, async (req, res) => {
  const { key, name, base_url } = req.body;
  if (!key || !name || !base_url) {
    return res.status(400).json({ error: 'key, name, and base_url are required' });
  }
  if (!SYSTEM_API_KEY_ENV[key]) {
    return res.status(400).json({ error: 'Unsupported system key' });
  }
  try {
    const test = await fetchFromSystem(key, `${base_url.replace(/\/$/, '')}/api/db-check`, {
      timeoutMs: getSystemHealthTimeoutMs()
    });
    if (!test.ok) {
      return res.status(400).json({ error: 'Could not reach your system at that URL. Make sure it is deployed and /api/db-check returns 200.' });
    }
    await pool.query(
      `INSERT INTO systems (key, name, base_url)
       VALUES ($1, $2, $3)
       ON CONFLICT (key) DO UPDATE SET name = $2, base_url = $3, registered_at = NOW()`,
      [key, name, base_url]
    );
    res.json({ ok: true, message: `${name} registered successfully with the IT Department Hub!` });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Student login
app.post('/hub/login', async (req, res) => {
  try {
    const registry = await getRegistry();
    const sr = registry['student-records'];
    if (!sr) return res.status(503).json({ error: 'Student Records not configured' });
    const r = await fetchFromSystem('student-records', `${sr.baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ student_id: (req.body || {}).student_id, password: (req.body || {}).password })
    });
    return await sendSystemResponse(res, r);
  } catch (err) {
    res.status(502).json({ error: 'Failed to reach Student Records', details: err.message });
  }
});

// Employee login
app.post('/hub/staff-login', async (req, res) => {
  try {
    const registry = await getRegistry();
    const sr = registry['student-records'];
    if (!sr) return res.status(503).json({ error: 'Student Records not configured' });
    const r = await fetchFromSystem('student-records', `${sr.baseUrl}/api/auth/staff-login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ employee_id: (req.body || {}).employee_id, password: (req.body || {}).password })
    });
    return await sendSystemResponse(res, r);
  } catch (err) {
    res.status(502).json({ error: 'Failed to reach Student Records', details: err.message });
  }
});

// Health check — reads from DB
app.get('/hub/status', async (req, res) => {
  try {
    const registry = await getRegistry();
    const checks = await Promise.all(Object.entries(registry).map(async ([key, system]) => {
      if (!system.baseUrl) {
        return [key, { name: system.name, status: 'not-configured', error: 'URL not set yet' }];
      }
      try {
        const start = Date.now();
        const r = await fetchFromSystem(key, `${system.baseUrl.replace(/\/$/, '')}/api/db-check`, {
          timeoutMs: getSystemHealthTimeoutMs()
        });
        const ms = Date.now() - start;
        return [key, { name: system.name, status: r.ok ? 'up' : 'down', responseTimeMs: ms }];
      } catch (err) {
        const missingKey = err.message.endsWith('is not configured');
        return [key, { name: system.name, status: missingKey ? 'not-configured' : 'down', error: err.message }];
      }
    }));
    const results = Object.fromEntries(checks);
    return res.json(results);
  } catch (err) {
    console.error('Hub status check failed:', err.message);
    return res.status(503).json({ error: 'Unable to read registered systems from the Hub database' });
  }
});

// Admin access uses a server-side password and proxies partner API calls.
app.post('/hub/admin/login', async (req, res) => {
  const { ADMIN_USERNAME, ADMIN_PASSWORD, ADMIN_AUTH_SECRET } = process.env;
  if (!ADMIN_USERNAME || !ADMIN_PASSWORD || !ADMIN_AUTH_SECRET || ADMIN_AUTH_SECRET.length < 32) {
    return res.status(503).json({ error: 'Admin login is not configured. Set ADMIN_USERNAME, ADMIN_PASSWORD, and ADMIN_AUTH_SECRET.' });
  }
  const username = Buffer.from(String((req.body || {}).username || ''));
  const password = Buffer.from(String((req.body || {}).password || ''));
  const expectedUsername = Buffer.from(ADMIN_USERNAME);
  const expectedPassword = Buffer.from(ADMIN_PASSWORD);
  const usernameMatches = username.length === expectedUsername.length && crypto.timingSafeEqual(username, expectedUsername);
  const passwordMatches = password.length === expectedPassword.length && crypto.timingSafeEqual(password, expectedPassword);
  if (!usernameMatches || !passwordMatches) return res.status(401).json({ error: 'Incorrect username or password' });
  const payload = Buffer.from(JSON.stringify({ sid: ADMIN_USERNAME, type: 'admin', exp: Date.now() + 8 * 60 * 60 * 1000 })).toString('base64url');
  const signature = crypto.createHmac('sha256', ADMIN_AUTH_SECRET).update(payload).digest('base64url');
  return res.json({ token: `${payload}.${signature}` });
});

app.post('/hub/enrollment-submissions', requireEnrollmentSubmissionKey, async (req, res) => {
  const { submission_id: submissionId, full_name: fullName, student_id: studentId, email } = req.body || {};
  if (typeof submissionId !== 'string' || !submissionId.trim() || submissionId.length > 120 ||
      typeof fullName !== 'string' || !fullName.trim() || fullName.length > 160 ||
      (studentId != null && (typeof studentId !== 'string' || studentId.length > 64)) ||
      (email != null && (typeof email !== 'string' || email.length > 254))) {
    return res.status(400).json({ error: 'submission_id and full_name are required; student_id and email must be valid strings' });
  }
  try {
    const result = await pool.query(
      `INSERT INTO enrollment_submissions (submission_id, full_name, student_id, email)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (submission_id) DO NOTHING
       RETURNING submission_id, submitted_at`,
      [submissionId.trim(), fullName.trim(), studentId?.trim() || null, email?.trim() || null]
    );
    return res.status(result.rowCount ? 201 : 200).json({
      ok: true,
      duplicate: result.rowCount === 0,
      submission_id: submissionId.trim(),
      submitted_at: result.rows[0]?.submitted_at || null
    });
  } catch (err) {
    console.error('Enrollment submission tracking failed:', err.message);
    return res.status(503).json({ error: 'Enrollment submission could not be recorded' });
  }
});

app.get('/hub/admin/enrollment-submissions', requireAdmin, async (req, res) => {
  const search = String(req.query.q || '').trim().slice(0, 120);
  const requestedLimit = Number.parseInt(req.query.limit, 10);
  const requestedOffset = Number.parseInt(req.query.offset, 10);
  const limit = Number.isInteger(requestedLimit) ? Math.min(Math.max(requestedLimit, 1), 100) : 50;
  const offset = Number.isInteger(requestedOffset) ? Math.max(requestedOffset, 0) : 0;
  try {
    const [count, submissions] = await Promise.all([
      pool.query(
        `SELECT COUNT(*)::int AS total
         FROM enrollment_submissions
         WHERE $1 = '' OR full_name ILIKE '%' || $1 || '%' OR student_id ILIKE '%' || $1 || '%' OR email ILIKE '%' || $1 || '%'`,
        [search]
      ),
      pool.query(
        `SELECT submission_id, full_name, student_id, email, submitted_at
         FROM enrollment_submissions
         WHERE $1 = '' OR full_name ILIKE '%' || $1 || '%' OR student_id ILIKE '%' || $1 || '%' OR email ILIKE '%' || $1 || '%'
         ORDER BY submitted_at DESC, submission_id
         LIMIT $2 OFFSET $3`,
        [search, limit, offset]
      )
    ]);
    return res.json({ items: submissions.rows, total: count.rows[0]?.total || 0, limit, offset });
  } catch (err) {
    console.error('Enrollment tracker query failed:', err.message);
    return res.status(503).json({ error: 'Enrollment submissions are unavailable' });
  }
});

app.post('/hub/admin/students', requireAdmin, async (req, res) => {
  const { student_id, full_name, password } = req.body || {};
  if (!student_id || !full_name || typeof password !== 'string' || password.length < 8) {
    return res.status(400).json({ error: 'Student ID, full name, and password (at least 8 characters) are required' });
  }
  let baseUrl;
  let studentCreated = false;
  try {
    const registry = await getRegistry();
    const system = registry['student-records'];
    if (!system) return res.status(503).json({ error: 'Student Records system not configured' });
    baseUrl = system.baseUrl.replace(/\/$/, '');

    const { password: initialPassword, ...studentProfile } = req.body;
    const created = await fetchFromSystem('student-records', `${baseUrl}/api/students`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(studentProfile)
    });
    if (!created.ok) return await sendSystemResponse(res, created);
    studentCreated = true;

    const passwordSet = await fetchFromSystem('student-records', `${baseUrl}/api/auth/set-password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ student_id, password: initialPassword })
    });
    if (!passwordSet.ok) {
      await fetchFromSystem('student-records', `${baseUrl}/api/students/${encodeURIComponent(student_id)}`, { method: 'DELETE' }).catch(() => {});
      studentCreated = false;
      return await sendSystemResponse(res, passwordSet);
    }

    studentCreated = false;
    return res.status(201).json({ ok: true, student_id });
  } catch (err) {
    if (studentCreated && baseUrl) {
      await fetchFromSystem('student-records', `${baseUrl}/api/students/${encodeURIComponent(student_id)}`, { method: 'DELETE' }).catch(() => {});
    }
    return res.status(502).json({ error: 'Failed to create student in Student Records', details: err.message });
  }
});

app.get('/hub/admin/students', requireAdmin, async (req, res) => {
  try {
    return await proxySystemRequest(res, 'student-records', '/api/students');
  } catch (err) {
    return res.status(502).json({ error: 'Failed to reach Student Records', details: err.message });
  }
});

app.get('/hub/admin/students/:id/profile', requireAdmin, async (req, res) => {
  try {
    return await proxySystemRequest(res, 'student-records', `/api/students/${encodeURIComponent(req.params.id)}/profile`);
  } catch (err) {
    return res.status(502).json({ error: 'Failed to reach Student Records', details: err.message });
  }
});

app.get('/hub/admin/students/:id/grades', requireAdmin, async (req, res) => {
  try {
    return await proxySystemRequest(res, 'student-records', `/api/students/${encodeURIComponent(req.params.id)}/grades`);
  } catch (err) {
    return res.status(502).json({ error: 'Failed to reach Student Records', details: err.message });
  }
});

app.get('/hub/admin/employees', requireAdmin, async (req, res) => {
  try {
    const registry = await getRegistry();
    const system = registry['student-records'];
    if (!system) return res.status(503).json({ error: 'Student Records system not configured' });
    const response = await fetchFromSystem('student-records', `${system.baseUrl.replace(/\/$/, '')}/api/employees`);
    const text = await response.text();
    let data;
    try { data = JSON.parse(text); } catch { return res.status(response.status).json({ error: 'Student Records returned a non-JSON response' }); }
    if (!response.ok || !Array.isArray(data)) return res.status(response.status).json(data);
    return res.status(response.status).json(data.map(employee => {
      const { password, password_hash: passwordHash, ...safeEmployee } = employee;
      return { ...safeEmployee, has_password: Boolean(passwordHash || employee.has_password) };
    }));
  } catch (err) {
    return res.status(502).json({ error: 'Failed to reach Student Records', details: err.message });
  }
});

app.post('/hub/admin/employees', requireAdmin, async (req, res) => {
  const { employee_id, full_name, role, password } = req.body || {};
  if (!employee_id || !full_name || !['admin', 'records', 'it'].includes(role) || typeof password !== 'string' || password.length < 8) {
    return res.status(400).json({ error: 'Valid employee_id, full_name, role, and password (at least 8 characters) are required' });
  }
  let baseUrl;
  let employeeCreated = false;
  try {
    const registry = await getRegistry();
    const system = registry['student-records'];
    if (!system) return res.status(503).json({ error: 'Student Records system not configured' });
    baseUrl = system.baseUrl.replace(/\/$/, '');
    const created = await fetchFromSystem('student-records', `${baseUrl}/api/employees`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ employee_id, full_name, role })
    });
    if (!created.ok) return await sendSystemResponse(res, created);
    employeeCreated = true;
    const passwordSet = await fetchFromSystem('student-records', `${baseUrl}/api/auth/set-staff-password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ employee_id, password })
    });
    if (!passwordSet.ok) {
      await fetchFromSystem('student-records', `${baseUrl}/api/employees/${encodeURIComponent(employee_id)}`, { method: 'DELETE' }).catch(() => {});
      employeeCreated = false;
      return await sendSystemResponse(res, passwordSet);
    }
    employeeCreated = false;
    return await sendSystemResponse(res, passwordSet);
  } catch (err) {
    if (employeeCreated && baseUrl) {
      await fetchFromSystem('student-records', `${baseUrl}/api/employees/${encodeURIComponent(employee_id)}`, { method: 'DELETE' }).catch(() => {});
    }
    return res.status(502).json({ error: 'Failed to update employees in Student Records', details: err.message });
  }
});

app.post('/hub/admin/employees/:id/password', requireAdmin, async (req, res) => {
  const { password } = req.body || {};
  if (typeof password !== 'string' || password.length < 8) {
    return res.status(400).json({ error: 'Password must be at least 8 characters' });
  }
  try {
    return await proxySystemRequest(res, 'student-records', '/api/auth/set-staff-password', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ employee_id: req.params.id, password })
    });
  } catch (err) {
    return res.status(502).json({ error: 'Failed to reset employee password', details: err.message });
  }
});

app.delete('/hub/admin/employees/:id', requireAdmin, async (req, res) => {
  try {
    return await proxySystemRequest(res, 'student-records', `/api/employees/${encodeURIComponent(req.params.id)}`, { method: 'DELETE' });
  } catch (err) {
    return res.status(502).json({ error: 'Failed to delete employee', details: err.message });
  }
});

// Student search
app.get('/hub/students/search', requireEmployee, async (req, res) => {
  const q = req.query.q;
  if (!q || !q.trim()) return res.status(400).json({ error: 'Query parameter q is required' });
  try {
    const registry = await getRegistry();
    const sr = registry['student-records'];
    const r = await fetchFromSystem('student-records', `${sr.baseUrl}/api/students?search=${encodeURIComponent(q)}`);
    return await sendSystemResponse(res, r);
  } catch (err) {
    res.status(502).json({ error: 'Failed to reach Student Records', details: err.message });
  }
});

app.get('/hub/students/:id', requireOwnRecord, async (req, res) => {
  try {
    const registry = await getRegistry();
    const sr = registry['student-records'];
    const r = await fetchFromSystem('student-records', `${sr.baseUrl}/api/students/${encodeURIComponent(req.params.id)}/profile`);
    return await sendSystemResponse(res, r);
  } catch (err) {
    res.status(502).json({ error: 'Failed to reach Student Records', details: err.message });
  }
});

app.get('/hub/students/:id/grades', requireOwnRecord, async (req, res) => {
  try {
    const registry = await getRegistry();
    const sr = registry['student-records'];
    const r = await fetchFromSystem('student-records', `${sr.baseUrl}/api/students/${encodeURIComponent(req.params.id)}/grades`);
    return await sendSystemResponse(res, r);
  } catch (err) {
    res.status(502).json({ error: 'Failed to reach Student Records', details: err.message });
  }
});

app.get('/hub/students/:id/enrollment', requireOwnRecord, async (req, res) => {
  const registry = await getRegistry();
  const sys = registry['enrollment'];
  if (!sys) return res.status(503).json({ error: 'Enrollment system not configured yet' });
  try {
    const r = await fetchFromSystem('enrollment', `${sys.baseUrl}/api/students/${encodeURIComponent(req.params.id)}/schedule`);
    return await sendSystemResponse(res, r);
  } catch (err) {
    res.status(502).json({ error: 'Failed to reach Enrollment system', details: err.message });
  }
});

app.get('/hub/students/:id/finance', requireOwnRecord, async (req, res) => {
  const registry = await getRegistry();
  const sys = registry['finance'];
  if (!sys) return res.status(503).json({ error: 'Finance system not configured yet' });
  try {
    const r = await fetchFromSystem('finance', `${sys.baseUrl.replace(/\/$/, '')}/api/transactions/balance/${encodeURIComponent(req.params.id)}`);
    return await sendSystemResponse(res, r);
  } catch (err) {
    res.status(502).json({ error: 'Failed to reach Finance system', details: err.message });
  }
});

app.get('/hub/students/:id/lms', requireOwnRecord, async (req, res) => {
  const registry = await getRegistry();
  const sys = registry['lms'];
  if (!sys) return res.status(503).json({ error: 'LMS system not configured yet' });
  try {
    const r = await fetchFromSystem('lms', `${sys.baseUrl}/api/students/${encodeURIComponent(req.params.id)}/courses`);
    return await sendSystemResponse(res, r);
  } catch (err) {
    res.status(502).json({ error: 'Failed to reach LMS system', details: err.message });
  }
});

// Full bundle — login required
app.get('/hub/students/:id/full', requireOwnRecord, async (req, res) => {
  const id = req.params.id;
  const registry = await getRegistry();
  const srBase = registry['student-records']?.baseUrl;

  const safe = async (fn) => {
    try { return { ok: true, data: await fn() }; }
    catch (e) { return { ok: false, error: e.message }; }
  };
  const fetchJSON = async (systemKey, url, headers = {}) => {
    const r = await fetchFromSystem(systemKey, url, { headers });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const contentType = r.headers.get('content-type') || '';
    if (!contentType.includes('application/json')) throw new Error(`HTTP ${r.status}: non-JSON response`);
    return r.json();
  };

  const enrollment = registry['enrollment'];
  const finance = registry['finance'];
  const lms = registry['lms'];

  const [profile, grades, enrollmentData, financeData, lmsData] = await Promise.all([
    safe(() => fetchJSON('student-records', `${srBase}/api/students/${encodeURIComponent(id)}/profile`)),
    safe(() => fetchJSON('student-records', `${srBase}/api/students/${encodeURIComponent(id)}/grades`)),
    enrollment ? safe(() => fetchJSON('enrollment', `${enrollment.baseUrl}/api/students/${encodeURIComponent(id)}/schedule`)) : { ok: false, error: 'not-configured' },
    finance ? safe(() => fetchJSON('finance', `${finance.baseUrl.replace(/\/$/, '')}/api/transactions/balance/${encodeURIComponent(id)}`)) : { ok: false, error: 'not-configured' },
    lms ? safe(() => fetchJSON('lms', `${lms.baseUrl}/api/students/${encodeURIComponent(id)}/courses`)) : { ok: false, error: 'not-configured' },
  ]);

  if (!profile.ok) return res.status(404).json({ error: 'Student not found or Student Records offline' });

  res.json({
    profile: profile.data,
    grades: grades.ok ? grades.data : [],
    gradesError: grades.ok ? null : grades.error,
    enrollment: enrollmentData.ok ? enrollmentData.data : null,
    enrollmentError: enrollmentData.ok ? null : enrollmentData.error,
    finance: financeData.ok ? financeData.data : null,
    financeError: financeData.ok ? null : financeData.error,
    lms: lmsData.ok ? lmsData.data : null,
    lmsError: lmsData.ok ? null : lmsData.error,
  });
});

const PORT = process.env.PORT || 4000;
const ENROLLMENT_FORM_URL = process.env.ENROLLMENT_FORM_URL || 'https://csfj-portal.onrender.com/';

async function startServer() {
  await pool.query(`CREATE TABLE IF NOT EXISTS systems (
    key TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    base_url TEXT NOT NULL,
    registered_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`);
  await pool.query(`CREATE TABLE IF NOT EXISTS enrollment_submissions (
    submission_id TEXT PRIMARY KEY,
    full_name TEXT NOT NULL,
    student_id TEXT,
    email TEXT,
    submitted_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`);
  await pool.query('CREATE INDEX IF NOT EXISTS enrollment_submissions_submitted_at_idx ON enrollment_submissions (submitted_at DESC)');
  if (studentRecordsPool) await initializeStudentRecordsDatabase(studentRecordsPool);
  else console.warn('Student Records replacement is disabled: STUDENT_RECORDS_DATABASE_URL is not configured');
  app.listen(PORT, () => console.log(`Central Hub running on port ${PORT}`));
}

if (require.main === module) {
  startServer().catch(error => {
    console.error('Hub database initialization failed:', error.message);
    process.exitCode = 1;
  });
}

module.exports = { app, pool, startServer };