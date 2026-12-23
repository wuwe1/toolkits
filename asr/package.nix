# Speech to text on a Mac with Apple silicon, one model for every program instead of one install
# each. Qwen3-ASR-0.6B, scored on our own recordings in github.com/wuwe1/bench (asr/): one model for
# both uses, so it loads once; 1.7B is a point better for files at twice the memory, and worse for
# realtime. Both halves are mlx-audio's own:
# - asr-server: its server, the model kept loaded, the OpenAI Audio API (POST
#   /v1/audio/transcriptions with the model's name; the /v1/realtime WebSocket detects the end of
#   speech itself). Requests queue in its one worker: about 0.3 s an utterance, 2 s more for the
#   first after a restart. Its own flags (--host, --port, --log-dir) pass through.
# - asr: `asr --audio <file> --output-path <name> --format txt|srt|vtt|json`, its CLI in the
#   caller's own process, so a long file never queues ahead of a realtime request. Loading takes
#   about 2 s, nothing beside a file's minutes.
# The model downloads from Hugging Face on first use into ~/.cache/huggingface.
{
  lib,
  pkgs,
  python313,
  darwin,
  ffmpeg-headless,
  writeShellApplication,
  symlinkJoin,
  pyproject-nix,
  uv2nix,
  pyproject-build-systems,
}:
let
  model = "mlx-community/Qwen3-ASR-0.6B-8bit";
  workspace = uv2nix.lib.workspace.loadWorkspace { workspaceRoot = ./.; };
  python = (pkgs.callPackage pyproject-nix.build.packages { python = python313; }).overrideScope (
    lib.composeManyExtensions [
      pyproject-build-systems.overlays.wheel
      (workspace.mkPyprojectOverlay { sourcePreference = "wheel"; })
      # mlx's extension loads libmlx from mlx/lib, which pip fills from the mlx-metal wheel in the
      # same directory; the store keeps the two apart, so it is told where mlx-metal's is
      (final: prev: {
        mlx = prev.mlx.overrideAttrs (old: {
          nativeBuildInputs = old.nativeBuildInputs ++ [ darwin.autoSignDarwinBinariesHook ];
          preFixup = ''
            install_name_tool -add_rpath ${final.mlx-metal}/${final.python.sitePackages}/mlx/lib \
              $out/${final.python.sitePackages}/mlx/core.cpython-*-darwin.so
          '';
        });
      })
    ]
  );
  env = python.mkVirtualEnv "asr" workspace.deps.default;
in
symlinkJoin {
  name = "asr";
  paths = [
    (writeShellApplication {
      name = "asr";
      runtimeInputs = [ ffmpeg-headless ]; # mlx-audio reads m4a and opus through it
      # --language left empty detects it (the CLI's own default is English)
      text = ''exec ${env}/bin/mlx_audio.stt.generate --model ${model} --language "" "$@"'';
    })
    (writeShellApplication {
      name = "asr-server";
      runtimeInputs = [ ffmpeg-headless ];
      text = ''exec ${env}/bin/mlx_audio.server --realtime-model ${model} "$@"'';
    })
  ];
  meta = {
    mainProgram = "asr";
    # mlx: Apple silicon only
    platforms = [ "aarch64-darwin" ];
  };
}
