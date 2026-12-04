from pathlib import Path

from datatiles.cli import coords, main


def test_coordinate_parser_handles_points_and_intervals():
    assert coords(["time=2026-08-27T00:00:00Z", "depth=[5,10)"]) == {
        "time":"2026-08-27T00:00:00Z", "depth":("5","10",True,False)}


def test_complete_cli_roundtrip(tmp_path,capsys):
    database=tmp_path/"cli.datatiles"; source=tmp_path/"tile.bin"; output=tmp_path/"out.bin"
    source.write_bytes(b"scientific tile")
    assert main(["init",str(database),"--name","CLI fixture","--format","bin"])==0
    assert main(["add-dimension",str(database),"variable","text"])==0
    assert main(["put",str(database),"1","0","1",str(source),"--coord","variable=depth"])==0
    assert main(["get",str(database),"1","0","1",str(output),"--coord","variable=depth"])==0
    assert output.read_bytes()==source.read_bytes()
    assert main(["select",str(database),"--coord","variable=depth"])==0
    assert main(["contents",str(database)])==0
    assert '"data_type": "raster"' in capsys.readouterr().out
    assert main(["validate",str(database)])==0


def test_cli_missing_tile_has_distinct_exit_status(tmp_path):
    database=tmp_path/"empty.datatiles"; output=tmp_path/"out.bin"
    main(["init",str(database)])
    assert main(["get",str(database),"0","0","0",str(output)])==2
    assert not output.exists()


def test_console_entry_points_emit_results_without_prior_logging_configuration(tmp_path, capsys):
    """Installed console scripts call main() directly; results must not depend on __main__ setup."""
    import logging
    from datatiles import profile as profile_cli
    from test_profile import _profile_store
    root=logging.getLogger(); package=logging.getLogger("datatiles")
    saved=(list(root.handlers),list(package.handlers),package.propagate,package.level)
    for handler in list(root.handlers): root.removeHandler(handler)
    for handler in list(package.handlers): package.removeHandler(handler)
    package.propagate=True; package.setLevel(logging.NOTSET)
    try:
        with _profile_store(tmp_path) as store: path=store.path
        assert profile_cli.main([str(path),"-10,0","10,0","--samples","2","--format","csv"])==0
        captured=capsys.readouterr()
        assert captured.out.startswith("index,distance_m") and captured.err==""
        logging.getLogger("datatiles.profile").warning("diagnostic")
        assert "diagnostic" in capsys.readouterr().err
    finally:
        for handler in list(package.handlers): package.removeHandler(handler)
        root.handlers[:]=saved[0]; package.handlers[:]=saved[1]; package.propagate=saved[2]; package.setLevel(saved[3])
