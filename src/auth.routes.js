import {
  createHash,
  randomBytes,
  scrypt as scryptCallback,
  timingSafeEqual,
} from "node:crypto";
import { promisify } from "node:util";

const scrypt = promisify(scryptCallback);

const hashToken = (token) =>
  createHash("sha256").update(token).digest("hex");

async function verifyPassword(password, storedHash) {
  try {
    const parts = String(storedHash).split("$");
    if (parts.length !== 3 || parts[0] !== "scrypt") return false;

    const salt = Buffer.from(parts[1], "hex");
    const expected = Buffer.from(parts[2], "hex");

    if (!salt.length || !expected.length) return false;

    const actual = await scrypt(password, salt, expected.length);

    return (
      actual.length === expected.length &&
      timingSafeEqual(actual, expected)
    );
  } catch {
    return false;
  }
}

function positiveId(value) {
  const number = Number(value);
  return Number.isSafeInteger(number) && number > 0 ? number : null;
}

function publicUser(row) {
  return {
    id: Number(row.user_id),
    username: row.username,
    full_name: row.full_name,
    assignment_id: Number(row.assignment_id),
    role_code: row.role_code,
    role_name: row.role_name,
    project_id: row.project_id == null ? null : Number(row.project_id),
    center_id: row.center_id == null ? null : Number(row.center_id),
  };
}

export async function registerAuthRoutes(app, pool) {
  if (!pool || typeof pool.query !== "function") {
    throw new Error("registerAuthRoutes requires a PostgreSQL pool");
  }

  app.decorateRequest("user", null);
  app.decorateRequest("authSessionId", null);

  // Authenticate requests carrying a Bearer token.
  app.addHook("onRequest", async (request) => {
    request.user = null;
    request.authSessionId = null;

    const header = request.headers.authorization;
    if (!header || !header.startsWith("Bearer ")) return;

    const token = header.slice(7).trim();
    if (!/^[a-f0-9]{64}$/i.test(token)) return;

    const result = await pool.query(
      `SELECT
         s.id AS session_id,
         u.id AS user_id,
         u.username,
         u.full_name,
         a.id AS assignment_id,
         r.role_code,
         r.role_name,
         a.project_id,
         a.center_id
       FROM app_sessions s
       JOIN app_users u ON u.id = s.user_id
       JOIN user_role_assignments a
         ON a.id = s.assignment_id
        AND a.user_id = u.id
       JOIN app_roles r ON r.id = a.role_id
       WHERE s.token_hash = $1
         AND s.revoked_at IS NULL
         AND s.expires_at > NOW()
         AND u.is_active = TRUE
         AND a.is_active = TRUE
         AND r.is_active = TRUE
       LIMIT 1`,
      [hashToken(token)]
    );

    if (result.rowCount) {
      request.user = publicUser(result.rows[0]);
      request.authSessionId = Number(result.rows[0].session_id);
    }
  });

  // Basic in-memory login throttling.
  // This is per process and should later be replaced by shared rate limiting.
  const loginAttempts = new Map();
  const MAX_ATTEMPTS = 5;
  const WINDOW_MS = 15 * 60 * 1000;

  app.post("/api/auth/login", async (request, reply) => {
    const ip = request.ip || "unknown";
    const now = Date.now();
    const current = loginAttempts.get(ip);

    if (current && current.until > now && current.count >= MAX_ATTEMPTS) {
      return reply.code(429).send({
        status: "error",
        message: "تعداد تلاش‌های ورود بیش از حد مجاز است. کمی بعد دوباره تلاش کنید.",
      });
    }

    if (current && current.until <= now) loginAttempts.delete(ip);

    const username = String(request.body?.username ?? "").trim();
    const password = String(request.body?.password ?? "");
    const requestedAssignmentId = request.body?.assignment_id == null
      ? null
      : positiveId(request.body.assignment_id);

    if (!username || !password || (request.body?.assignment_id != null && !requestedAssignmentId)) {
      return reply.code(400).send({
        status: "error",
        message: "نام کاربری، رمز عبور و شناسه معتبر دسترسی الزامی است.",
      });
    }

    const userResult = await pool.query(
      `SELECT id, username, full_name, password_hash
       FROM app_users
       WHERE username = $1 AND is_active = TRUE
       LIMIT 1`,
      [username]
    );

    const user = userResult.rows[0];

    if (!user || !(await verifyPassword(password, user.password_hash))) {
      const entry = loginAttempts.get(ip);
      loginAttempts.set(ip, {
        count: entry && entry.until > now ? entry.count + 1 : 1,
        until: entry && entry.until > now ? entry.until : now + WINDOW_MS,
      });

      return reply.code(401).send({
        status: "error",
        message: "نام کاربری یا رمز عبور صحیح نیست.",
      });
    }

    loginAttempts.delete(ip);

    const assignmentsResult = await pool.query(
      `SELECT
         a.id AS assignment_id,
         r.role_code,
         r.role_name,
         a.project_id,
         a.center_id
       FROM user_role_assignments a
       JOIN app_roles r ON r.id = a.role_id
       WHERE a.user_id = $1
         AND a.is_active = TRUE
         AND r.is_active = TRUE
       ORDER BY a.id`,
      [user.id]
    );

    const assignments = assignmentsResult.rows;

    if (!assignments.length) {
      return reply.code(403).send({
        status: "error",
        message: "برای این کاربر هیچ سطح دسترسی فعالی تعریف نشده است.",
      });
    }

    let assignment;

    if (requestedAssignmentId) {
      assignment = assignments.find(
        (item) => Number(item.assignment_id) === requestedAssignmentId
      );

      if (!assignment) {
        return reply.code(403).send({
          status: "error",
          message: "سطح دسترسی انتخاب‌شده معتبر نیست.",
        });
      }
    } else if (assignments.length === 1) {
      assignment = assignments[0];
    } else {
      return reply.code(200).send({
        status: "select_assignment",
        message: "لطفاً سطح دسترسی موردنظر را انتخاب کنید.",
        assignments: assignments.map((item) => ({
          assignment_id: Number(item.assignment_id),
          role_code: item.role_code,
          role_name: item.role_name,
          project_id: item.project_id == null ? null : Number(item.project_id),
          center_id: item.center_id == null ? null : Number(item.center_id),
        })),
      });
    }

    const token = randomBytes(32).toString("hex");
    const tokenHash = hashToken(token);

    const sessionResult = await pool.query(
      `INSERT INTO app_sessions
         (user_id, assignment_id, token_hash, expires_at)
       VALUES ($1, $2, $3, NOW() + INTERVAL '12 hours')
       RETURNING id, expires_at`,
      [user.id, assignment.assignment_id, tokenHash]
    );

    return reply.send({
      status: "success",
      token,
      expires_at: sessionResult.rows[0].expires_at,
      user: {
        id: Number(user.id),
        username: user.username,
        full_name: user.full_name,
        assignment_id: Number(assignment.assignment_id),
        role_code: assignment.role_code,
        role_name: assignment.role_name,
        project_id: assignment.project_id == null ? null : Number(assignment.project_id),
        center_id: assignment.center_id == null ? null : Number(assignment.center_id),
      },
    });
  });

  app.get("/api/auth/me", async (request, reply) => {
    if (!request.user) {
      return reply.code(401).send({
        status: "error",
        message: "نشست معتبر نیست یا منقضی شده است.",
      });
    }

    return reply.send({ status: "success", user: request.user });
  });

  app.post("/api/auth/logout", async (request, reply) => {
    if (!request.authSessionId) {
      return reply.code(401).send({
        status: "error",
        message: "نشست معتبری برای خروج وجود ندارد.",
      });
    }

    await pool.query(
      `UPDATE app_sessions
       SET revoked_at = NOW()
       WHERE id = $1 AND revoked_at IS NULL`,
      [request.authSessionId]
    );

    return reply.send({
      status: "success",
      message: "خروج با موفقیت انجام شد.",
    });
  });
}
