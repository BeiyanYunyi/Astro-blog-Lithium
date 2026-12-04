export let setupBlogTypography:
  | typeof import('./blogTypography').setupBlogTypography
  | undefined;

export async function loadBlogTypography() {
  ({ setupBlogTypography } = await import('./blogTypography'));
}
