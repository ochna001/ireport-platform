/** Display legacy naming without altering stored messages or role keys. */
export const formatAdminLabel = (text: string): string =>
  text.replace(/\b(?:Main Dispatcher|System Admin)\b/gi, 'Admin');
