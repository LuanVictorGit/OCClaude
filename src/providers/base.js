/**
 * Interface base para providers
 * Cada provider deve expor:
 * - async handleMessages(reqBody, config, opts) -> { status, headers, body } ou streaming
 */

export class ProviderError extends Error {
  constructor(message, status = 500, details = null) {
    super(message);
    this.status = status;
    this.details = details;
  }
}

export function ensureModel(reqBody, config) {
  if (!reqBody.model) reqBody.model = config.defaultModel;
  return reqBody;
}
