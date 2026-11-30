/** Server-supplied text must not carry terminal control sequences. @param {string} value */
// eslint-disable-next-line no-control-regex -- stripping control characters is the point
export const printable = (value) => value.replace(/[\u0000-\u001f\u007f-\u009f]/g, '');
