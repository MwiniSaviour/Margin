# Bundled llama.cpp runtime

Place the pinned llama.cpp server here before packaging:

- `build/llama-server/win32-x64/margin-runtime.exe` and its DLLs
- `build/llama-server/darwin-arm64/llama-server`
- `build/llama-server/darwin-x64/llama-server`
- `build/llama-server/linux-x64/llama-server` and its libraries

The release build pins one llama.cpp release and copies the matching official
asset into the directory above. `npm run runtime:fetch` writes these files.
The Windows executable is renamed from `llama-server.exe` because Windows
Defender quarantines that exact filename on some machines.