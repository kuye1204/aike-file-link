export class FileLinkError extends Error {
  constructor(status, code, message, details = undefined) {
    super(message || code);
    this.name = 'FileLinkError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}
