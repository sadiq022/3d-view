"""Command line: python -m flattour <command> ..."""
from __future__ import annotations

import argparse
import sys
from pathlib import Path

from dotenv import load_dotenv

from .config import REPO_ROOT, load_config
from .providers import LOCAL_PROVIDERS, ProviderUnavailable, get_provider


def log(msg: str) -> None:
    print(msg, file=sys.stderr)


def default_project_dir(src: Path) -> Path:
    """Photos already inside projects/<name> are processed in place; otherwise use projects/<src name>."""
    src = Path(src)
    if src.resolve().parent.name == "projects":
        return src
    return Path("projects") / src.resolve().name


def check_send_allowed(provider: str, confirm_send: bool) -> bool:
    if provider in LOCAL_PROVIDERS or confirm_send:
        return True
    log(
        f"Refusing to send photos to '{provider}' without --confirm-send.\n"
        "  Photos leave this machine. Free tiers may use prompts to improve their products.\n"
        "  Only send sample or permission-cleared photos, to a provider whose data terms you checked."
    )
    return False


def _provider(name: str, cfg: dict, project: Path):
    try:
        return get_provider(name, cfg, project)
    except ProviderUnavailable as e:
        log(f"error: {e}")
        return None


def cmd_prepare(args, cfg) -> int:
    from .prepare import prepare

    out = Path(args.out) if args.out else default_project_dir(Path(args.src))
    prepare(Path(args.src), out, cfg, log=log)
    return 0


def cmd_label(args, cfg) -> int:
    from .labeling import label_project

    name = args.provider or cfg["provider"]
    if not check_send_allowed(name, args.confirm_send):
        return 2
    provider = _provider(name, cfg, Path(args.project))
    if provider is None:
        return 2
    label_project(Path(args.project), provider, log=log)
    return 0


def cmd_group(args, cfg) -> int:
    from .grouping import group_project

    name = args.provider or cfg["provider"]
    provider = _provider(name, cfg, Path(args.project))
    if provider is None:
        return 2
    group_project(Path(args.project), provider, cfg, log=log)
    return 0


def cmd_layout(args, cfg) -> int:
    from .layout import layout_project

    layout_project(Path(args.project), cfg, log=log)
    return 0


def cmd_run_all(args, cfg) -> int:
    from .grouping import group_project
    from .labeling import label_project
    from .layout import layout_project
    from .prepare import prepare

    name = args.provider or cfg["provider"]
    if not check_send_allowed(name, args.confirm_send):
        return 2
    project = Path(args.out) if args.out else default_project_dir(Path(args.src))
    prepare(Path(args.src), project, cfg, log=log)
    provider = _provider(name, cfg, project)
    if provider is None:
        return 2
    label_project(project, provider, log=log)
    group_project(project, provider, cfg, log=log)
    layout_project(project, cfg, log=log)
    log(f"done: {project / 'layout.json'}")
    return 0


def cmd_serve(args, cfg) -> int:
    from .serve import serve

    try:
        serve(Path(args.project), host=args.host, port=args.port, log=log)
    except OSError as e:
        if isinstance(e, FileNotFoundError):
            raise
        log(f"error: cannot listen on {args.host}:{args.port} ({e.strerror or e}). Try --port <other>.")
        return 1
    return 0


def cmd_todo(milestone: int):
    def run(args, cfg) -> int:
        log(f"`{args.command}` is not implemented yet (milestone {milestone}).")
        return 1
    return run


def build_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(prog="python -m flattour",
                                description="Photos of a flat -> estimated, editable 3D tour.")
    p.add_argument("--config", help="path to config.yaml (default: ./config.yaml or repo root)")
    sub = p.add_subparsers(dest="command", required=True)

    def add_provider(sp):
        sp.add_argument("--provider", help="override config.yaml provider")

    def add_confirm(sp):
        sp.add_argument("--confirm-send", action="store_true",
                        help="confirm these photos may be sent to a remote provider")

    sp = sub.add_parser("prepare", help="resize, strip EXIF, number photos")
    sp.add_argument("src", help="folder of photos")
    sp.add_argument("--out", help="project folder (default: projects/<src name>)")
    sp.set_defaults(func=cmd_prepare)

    sp = sub.add_parser("label", help="label each photo with the provider")
    sp.add_argument("project")
    add_provider(sp)
    add_confirm(sp)
    sp.set_defaults(func=cmd_label)

    sp = sub.add_parser("group", help="group photos into rooms and guess connections")
    sp.add_argument("project")
    add_provider(sp)
    sp.set_defaults(func=cmd_group)

    sp = sub.add_parser("layout", help="estimate room boxes and doors -> layout.json")
    sp.add_argument("project")
    sp.set_defaults(func=cmd_layout)

    sp = sub.add_parser("run-all", help="prepare + label + group + layout")
    sp.add_argument("src", help="folder of photos")
    sp.add_argument("--out", help="project folder (default: projects/<src name>)")
    add_provider(sp)
    add_confirm(sp)
    sp.set_defaults(func=cmd_run_all)

    sp = sub.add_parser("serve", help="serve the viewer locally")
    sp.add_argument("project")
    sp.add_argument("--port", type=int, default=8765, help="default 8765")
    sp.add_argument("--host", default="127.0.0.1",
                    help="default 127.0.0.1 (this machine only)")
    sp.set_defaults(func=cmd_serve)

    sp = sub.add_parser("export", help="write a standalone tour.html")
    sp.add_argument("project")
    sp.set_defaults(func=cmd_todo(6))

    sp = sub.add_parser("eval", help="compare providers on a labelled photo set")
    sp.add_argument("sets")
    sp.add_argument("--providers", default="mock")
    sp.set_defaults(func=cmd_todo(7))
    return p


def main(argv: list[str] | None = None) -> int:
    load_dotenv(REPO_ROOT / ".env")
    load_dotenv(Path.cwd() / ".env")
    args = build_parser().parse_args(argv)
    cfg = load_config(Path(args.config) if args.config else None)
    try:
        return args.func(args, cfg)
    except (FileNotFoundError, ValueError) as e:
        log(f"error: {e}")
        return 1
