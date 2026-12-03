"""Persistent CUDA music generator. JSON lines describe each raw PCM payload."""

import json
import os
import sys
import time


MODEL = "Runware/acestep-v15-turbo-diffusers"
REVISION = "be23effe449c5957947f3020fd63bee23c64abe4"
SAMPLE_RATE = 48_000
MIB = 1024**2


def load_model():
    from accelerate import cpu_offload_with_hook
    from diffusers import AceStepPipeline
    from huggingface_hub import snapshot_download
    import torch

    if not torch.cuda.is_available() or not torch.cuda.is_bf16_supported():
        raise RuntimeError("TuneAmp requires an NVIDIA GPU with CUDA and BF16 support")
    checkpoint = snapshot_download(
        MODEL,
        revision=REVISION,
        token=False,
        ignore_patterns=["audio_token*/*", "silence_latent.pt"],
    )
    torch.set_num_threads(4)
    pipe = AceStepPipeline.from_pretrained(
        checkpoint,
        dtype=torch.bfloat16,
        audio_tokenizer=None,
        audio_token_detokenizer=None,
    )
    pipe.set_progress_bar_config(disable=True)
    pipe.vae.enable_tiling()
    pipe.vae.tile_latent_min_length = 256
    # Keep the denoiser resident. Move the auxiliary models to CUDA as needed.
    device = torch.device("cuda:0")
    pipe.transformer.to(device)
    _, text_hook = cpu_offload_with_hook(pipe.text_encoder, device)
    _, condition_hook = cpu_offload_with_hook(
        pipe.condition_encoder, device, prev_module_hook=text_hook
    )
    _, decoder_hook = cpu_offload_with_hook(
        pipe.vae, device, prev_module_hook=condition_hook
    )
    if pipe.sample_rate != SAMPLE_RATE:
        raise RuntimeError(f"Unexpected model sample rate: {pipe.sample_rate}")
    return pipe, torch, decoder_hook


def generate(pipe, torch, decoder_hook, prompt, duration):
    start = time.monotonic()
    torch.cuda.reset_peak_memory_stats()
    with torch.inference_mode():
        audio = pipe(
            prompt=f"{prompt}. Instrumental music, no vocals.",
            lyrics="[Instrumental]",
            audio_duration=duration,
            guidance_scale=1.0,
            num_inference_steps=8,
        ).audios[0]
        decoder_hook.offload()
        if audio.shape != (2, duration * SAMPLE_RATE) or not torch.isfinite(audio).all():
            raise RuntimeError(f"Invalid stereo audio from model: {audio.shape}")
        pcm = audio.T.cpu().numpy().astype("<f4", copy=False).tobytes()
    return {
        "type": "segment",
        "bytes": len(pcm),
        "seconds": duration,
        "generation_seconds": round(time.monotonic() - start, 3),
        "peak_allocated_mib": round(torch.cuda.max_memory_allocated() / MIB),
        "peak_reserved_mib": round(torch.cuda.max_memory_reserved() / MIB),
    }, pcm


def main():
    # Keep even native library stdout out of the protocol.
    with os.fdopen(os.dup(sys.stdout.fileno()), "wb") as protocol:
        os.dup2(sys.stderr.fileno(), sys.stdout.fileno())

        def send(message, pcm=b""):
            protocol.write(json.dumps(message).encode("utf-8") + b"\n")
            protocol.write(pcm)
            protocol.flush()

        try:
            pipe, torch, decoder_hook = load_model()
        except Exception as exc:
            send({"type": "error", "message": str(exc)})
            raise
        send({
            "type": "ready",
            "model": "ACE-Step 1.5 Turbo",
            "gpu": torch.cuda.get_device_name(),
            "precision": "BF16",
        })
        for line in sys.stdin:
            try:
                request = json.loads(line)
                header, pcm = generate(
                    pipe, torch, decoder_hook, request["prompt"], request["seconds"]
                )
            except Exception as exc:
                send({"type": "error", "message": str(exc)})
                raise
            send(header, pcm)


if __name__ == "__main__":
    main()
