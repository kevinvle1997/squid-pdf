/** The browser's own words for the first field it wouldn't send, such as an address that isn't one, or null. */
export function unsendableIn(form: HTMLFormElement): string | null {
  for (const field of form.elements) {
    if (field instanceof HTMLInputElement && !field.validity.valid) return field.validationMessage;
  }
  return null;
}
