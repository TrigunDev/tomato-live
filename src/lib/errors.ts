export class HttpError extends Error { constructor(public status: number, message: string, public code = 'REQUEST_ERROR') { super(message); } }
export const errorBody = (code: string, message: string, details?: unknown) => ({ error: { code, message, ...(details ? { details } : {}) } });
