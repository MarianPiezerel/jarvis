export class AppError extends Error {
  constructor(
    message: string,
    public readonly statusCode = 500,
    public readonly code = "internal_error",
    public readonly expose = statusCode < 500,
  ) {
    super(message);
    this.name = "AppError";
  }
}

export const badRequest = (msg: string, code = "bad_request") => new AppError(msg, 400, code);
export const unauthorized = (msg = "Authentication required") => new AppError(msg, 401, "unauthorized");
export const forbidden = (msg = "Not allowed") => new AppError(msg, 403, "forbidden");
export const notFound = (msg = "Not found") => new AppError(msg, 404, "not_found");
export const conflict = (msg: string) => new AppError(msg, 409, "conflict");
