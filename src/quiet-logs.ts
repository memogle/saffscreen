// The model runtimes print informational native log lines through the
// console, and Chrome lists every warning as an extension error:
// - MediaPipe (glog style): "W1212 15:26:17.23 gl_context.cc:1072] OpenGL
//   error checking is disabled"
// - onnxruntime (often wrapped in ANSI colours): "[W:onnxruntime:, session_state.cc:1598
//   VerifyEachNodeIsAssignedToAnEp] Some nodes were not assigned ..."
// Drop exactly those lines; everything else still reaches the console.
const NATIVE = /^(?:\x1b\[[\d;]*m)?(?:[IWE]\d{4} \d\d:\d\d:\d\d\.\d+\s+\d+\s+\S+:\d+\]|INFO: |\S+ \S+ \[[VIW]:onnxruntime|\[[VIW]:onnxruntime)/;
for (const level of ['log', 'info', 'warn', 'error'] as const) {
  const original = console[level].bind(console);
  console[level] = (...args: unknown[]) => {
    if (typeof args[0] === 'string' && NATIVE.test(args[0])) return;
    original(...args);
  };
}

// Chrome on Windows warns "The powerPreference option is currently ignored
// when calling requestAdapter() on Windows" whenever the option is passed, and
// onnxruntime's WebGPU backend always passes it. It has no effect there, so
// strip it before the call.
const gpu = (navigator as unknown as { gpu?: { requestAdapter(o?: object): Promise<unknown> } }).gpu;
if (gpu && /Windows/i.test(navigator.userAgent)) {
  const request = gpu.requestAdapter.bind(gpu);
  gpu.requestAdapter = (options?: object) => {
    if (options && 'powerPreference' in options) {
      const { powerPreference: _ignored, ...rest } = options as { powerPreference?: unknown };
      return request(rest);
    }
    return request(options);
  };
}
