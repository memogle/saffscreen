// MediaPipe's WebAssembly runtime prints its native log lines (glog style,
// e.g. "W1212 15:26:17.23 gl_context.cc:1072] OpenGL error checking is
// disabled") through console.warn/error. They are informational, but Chrome
// lists them as extension errors, so drop exactly those lines.
const GLOG = /^(?:[IWE]\d{4} \d\d:\d\d:\d\d\.\d+\s+\d+\s+\S+:\d+\]|INFO: )/;
for (const level of ['log', 'info', 'warn', 'error'] as const) {
  const original = console[level].bind(console);
  console[level] = (...args: unknown[]) => {
    if (typeof args[0] === 'string' && GLOG.test(args[0])) return;
    original(...args);
  };
}
