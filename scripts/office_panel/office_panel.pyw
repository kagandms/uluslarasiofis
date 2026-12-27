"""One small window for the office PC services. `--ensure` starts missing services without a window."""
import sys


def ensure() -> int:
    import office_status as office
    try:
        office.start_missing(office.list_processes())
        return 0
    except Exception:
        return 1


if __name__ == '__main__':
    if '--ensure' in sys.argv[1:]:
        raise SystemExit(ensure())
    from panel_window import main
    main()
