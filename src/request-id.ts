const REQUEST_ID_PATTERN = /^[\x21-\x7E]{1,128}$/;

export const REQUEST_ID_VALIDATION_MESSAGE = "requestId 必须是 1-128 位 ASCII 标识符。";

export function isValidRequestId(value: string): boolean {
  return REQUEST_ID_PATTERN.test(value);
}
