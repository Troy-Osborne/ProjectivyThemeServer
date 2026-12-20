"""Opt-in local device tools, independent of the offline editor."""
import argparse
import json
from pathlib import Path
import sys
import zipfile

from device.profiles import synthetic, discover, replay, read_json, save_json, validate
from device.deploy import Bundle, plan, stage, VirtualDevice


def main(argv=None):
    p = argparse.ArgumentParser(description=__doc__)
    commands = p.add_subparsers(dest="command", required=True)
    s = commands.add_parser("virtual", help="Create a synthetic device profile")
    s.add_argument("output", type=Path)
    s.add_argument("--preset", choices=["modern", "png-only", "no-storage", "unknown"], default="modern")
    s = commands.add_parser("discover", help="Read only explicitly authorised local Termux properties")
    s.add_argument("output", type=Path)
    s.add_argument("--authorize-local-read", action="store_true")
    s.add_argument("--folder", type=Path)
    s.add_argument("--projectivy-version", help="Optional owner-reported version")
    s = commands.add_parser("replay", help="Import authorised historical profile as replay, never live evidence")
    s.add_argument("source", type=Path)
    s.add_argument("output", type=Path)
    s.add_argument("--authorize-import", action="store_true")
    s = commands.add_parser("inspect", help="Validate and display a portable profile")
    s.add_argument("profile", type=Path)
    for name in ("plan", "stage"):
        s = commands.add_parser(name, help="Plan or stage media locally; never apply launcher settings")
        s.add_argument("bundle", type=Path)
        s.add_argument("profile", type=Path)
        if name == "stage":
            s.add_argument("folder", type=Path)
            s.add_argument("--approve", required=True, help="Exact approval digest printed by plan")
            s.add_argument("--fault", choices=["disconnect", "permission", "disk-full", "corruption"],
                           help="Inject a failure only on a simulated device")
        else:
            s.add_argument("--output", type=Path)
    args = p.parse_args(argv)
    try:
        if args.command == "virtual":
            save_json(args.output, synthetic(args.preset))
        elif args.command == "discover":
            save_json(args.output, discover(args.authorize_local_read, args.folder, args.projectivy_version))
        elif args.command == "replay":
            if not args.authorize_import:
                raise PermissionError("Explicit --authorize-import required")
            save_json(args.output, replay(read_json(args.source)))
        elif args.command == "inspect":
            print(json.dumps(validate(read_json(args.profile)), indent=2))
        else:
            profile = validate(read_json(args.profile))
            bundle = Bundle(args.bundle)
            if args.command == "plan":
                result = plan(bundle, profile)
                if args.output:
                    save_json(args.output, result)
                print(json.dumps(result, indent=2))
                return 2 if result["blocked"] else 0
            if profile["mode"] == "simulation":
                result = VirtualDevice(args.folder, profile).transfer(bundle, args.approve, args.fault)
            else:
                result = stage(bundle, profile, args.folder, args.approve, args.fault)
            print("Local verified media staged:", result)
            print("No launcher settings changed. Physical restore remains unverified.")
    except (OSError, ValueError, TypeError, KeyError, RuntimeError, zipfile.BadZipFile) as error:
        print("Operation stopped:", error, file=sys.stderr)
        return 2
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
