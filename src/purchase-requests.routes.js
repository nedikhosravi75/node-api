
/**
 * Atyieh Catering - Purchase Requests API
 *
 * مدیریت درخواست خرید داخلی سامانه
 * مستقل از اسناد انبار
 *
 * اتصال در server.js:
 * import { registerPurchaseRequestRoutes } from "./purchase-requests.routes.js";
 * await registerPurchaseRequestRoutes(app, pool);
 *
 * امنیت:
 * - تمام مسیرها نیازمند کاربر احراز هویت‌شده هستند.
 * - شناسه کاربر از request.user دریافت می‌شود.
 * - دسترسی بر اساس نقش و پروژه/مرکز تخصیص‌یافته کنترل می‌شود.
 */

function httpError(statusCode, message) {
  const error = new Error(message);
  error.statusCode = statusCode;
  return error;
}

function positiveId(value) {
  const number = Number(value);

  return Number.isSafeInteger(number) && number > 0
    ? number
    : null;
}

function requireUser(request) {
  const user = request.user;

  if (
    !user ||
    !positiveId(user.id) ||
    !positiveId(user.assignment_id) ||
    !user.role_code
  ) {
    throw httpError(
      401,
      "برای استفاده از درخواست خرید ابتدا وارد سامانه شوید."
    );
  }

  return user;
}

function getRole(user) {
  return String(user.role_code || "").toUpperCase();
}

function canManageAll(user) {
  return getRole(user) === "SYSTEM_ADMIN";
}

function canCreatePurchaseRequest(user) {
  return [
    "SYSTEM_ADMIN",
    "WAREHOUSE_OPERATOR",
  ].includes(getRole(user));
}

function canApprovePurchaseRequest(user) {
  return [
    "SYSTEM_ADMIN",
    "PROJECT_MANAGER",
  ].includes(getRole(user));
}

/**
 * بررسی دسترسی کاربر به انبار
 *
 * SYSTEM_ADMIN:
 * دسترسی به همه انبارها
 *
 * PROJECT_MANAGER:
 * دسترسی به انبارهای پروژه تخصیص‌یافته
 *
 * WAREHOUSE_OPERATOR:
 * دسترسی به انبار مرکز تخصیص‌یافته
 */
async function assertPurchaseWarehouseAccess(
  client,
  user,
  warehouseId
) {
  const result = await client.query(
    `SELECT
       id,
       project_id,
       center_id,
       is_active
     FROM warehouses
     WHERE id = $1`,
    [warehouseId]
  );

  if (
    !result.rowCount ||
    !result.rows[0].is_active
  ) {
    throw httpError(
      404,
      "انبار موردنظر پیدا نشد یا غیرفعال است."
    );
  }

  const warehouse = result.rows[0];
  const role = getRole(user);

  if (role === "SYSTEM_ADMIN") {
    return warehouse;
  }

  if (role === "PROJECT_MANAGER") {
    if (
      positiveId(user.project_id) !==
      Number(warehouse.project_id)
    ) {
      throw httpError(
        403,
        "به درخواست‌های خرید این پروژه دسترسی ندارید."
      );
    }

    return warehouse;
  }

  if (role === "WAREHOUSE_OPERATOR") {
    if (
      positiveId(user.center_id) !==
      Number(warehouse.center_id)
    ) {
      throw httpError(
        403,
        "فقط به انبار مرکز تخصیص‌یافته دسترسی دارید."
      );
    }

    return warehouse;
  }

  throw httpError(
    403,
    "نقش کاربری اجازه دسترسی به درخواست خرید را ندارد."
  );
}

export async function registerPurchaseRequestRoutes(
  app,
  pool
) {
  if (!pool || typeof pool.connect !== "function") {
    throw new Error(
      "registerPurchaseRequestRoutes requires a PostgreSQL pool"
    );
  }

  // مسیرهای درخواست خرید در مراحل بعدی اینجا ثبت می‌شوند.
}
