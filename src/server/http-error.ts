/** Error carrying an HTTP status; mapped to a JSON response by api() in page-helpers. */
export class HttpError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}
