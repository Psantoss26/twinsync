import importlib.machinery
import importlib.util
import json
import os
import tempfile
import unittest
from pathlib import Path

RAIZ = Path(__file__).resolve().parent.parent
_loader = importlib.machinery.SourceFileLoader("gemelo", str(RAIZ / "gemelo"))
_spec = importlib.util.spec_from_loader("gemelo", _loader)
g = importlib.util.module_from_spec(_spec)
_loader.exec_module(g)


class Dconf(unittest.TestCase):
    DUMP = (
        "[/]\nraiz=1\n\n"
        "[org/gnome/desktop/interface]\ncolor-scheme='prefer-dark'\ntext-scaling-factor=1.25\n\n"
        "[org/gnome/desktop/peripherals/touchpad]\ntap-to-click=true\n\n"
        "[org/gnome/nautilus/window-state]\nmaximized=true\n\n"
        "[org/gnome/shell]\nenabled-extensions=['a@b']\nwelcome-dialog-last-shown-version='50'\n"
    )

    def test_parsear_y_generar_es_reversible(self):
        claves = g.parsear_dconf(self.DUMP)
        self.assertEqual(claves["/raiz"], "1")
        self.assertEqual(claves["/org/gnome/shell/enabled-extensions"], "['a@b']")
        self.assertEqual(g.parsear_dconf(g.generar_dconf(claves)), claves)

    def test_filtrar_quita_claves_de_maquina(self):
        claves = g.parsear_dconf(g.filtrar_dconf(self.DUMP, g.DEFECTO["dconf"]["excluir"]))
        self.assertIn("/org/gnome/desktop/interface/color-scheme", claves)
        self.assertIn("/org/gnome/shell/enabled-extensions", claves)
        for fuera in ("/org/gnome/desktop/interface/text-scaling-factor",
                      "/org/gnome/desktop/peripherals/touchpad/tap-to-click",
                      "/org/gnome/nautilus/window-state/maximized",
                      "/org/gnome/shell/welcome-dialog-last-shown-version"):
            self.assertNotIn(fuera, claves)


class Apt(unittest.TestCase):
    def test_detecta_debs_sin_repositorio(self):
        policy = """code:
  Installed: 1.95
  Candidate: 1.95
  Version table:
 *** 1.95 500
        500 https://packages.microsoft.com/repos/code stable/main amd64 Packages
        100 /var/lib/dpkg/status
github-desktop:
  Installed: 3.4.0
  Candidate: 3.4.0
  Version table:
 *** 3.4.0 100
        100 /var/lib/dpkg/status
"""
        self.assertEqual(g.paquetes_sin_repositorio(policy), {"github-desktop"})

    def test_exclusiones_por_defecto(self):
        ex = g.DEFECTO["apps"]["excluir_apt"]
        self.assertTrue(g.coincide("nvidia-driver-580", ex))
        self.assertTrue(g.coincide("linux-generic-hwe-26.04", ex))
        self.assertFalse(g.coincide("code", ex))
        self.assertTrue(g.coincide("core24", g.DEFECTO["apps"]["excluir_snap"]))
        self.assertFalse(g.coincide("spotify", g.DEFECTO["apps"]["excluir_snap"]))


class Pendientes(unittest.TestCase):
    def setUp(self):
        self.cfg = g.DEFECTO
        self.man = {"codename": "otro", "fuentes": [], "llaves": [],
                    "apps": {"apt": ["htop", "vim"], "snap": [{"nombre": "spotify", "canal": "latest/stable", "classic": False}],
                             "flatpak": [], "deb_sueltos": ["github-desktop"]}}

    def test_instala_lo_que_falta_y_no_quita_lo_propio(self):
        inst = {"apt": {"vim", "solo-portatil"}, "snap": set(), "flatpak": set()}
        p = g.calcular_pendientes(self.cfg, self.man, Path("/x"), {}, inst, {})
        self.assertEqual(p["instalar"], ["apt:htop", "snap:spotify"])
        self.assertEqual(p["quitar"], [])
        self.assertEqual(p["sueltos"], ["github-desktop"])

    def test_propone_quitar_lo_desinstalado_en_el_principal(self):
        est = {"apps_aplicadas": ["apt:htop", "apt:vim", "apt:gimp", "snap:spotify"],
               "ignorados": []}
        inst = {"apt": {"vim", "htop", "gimp"}, "snap": {"spotify"}, "flatpak": set()}
        p = g.calcular_pendientes(self.cfg, self.man, Path("/x"), est, inst, {})
        self.assertEqual(p["quitar"], ["apt:gimp"])
        est["ignorados"] = ["apt:gimp"]
        self.assertEqual(g.calcular_pendientes(self.cfg, self.man, Path("/x"), est, inst, {})["quitar"], [])

    def test_no_propone_quitar_lo_que_ya_no_esta(self):
        est = {"apps_aplicadas": ["apt:gimp"], "pendientes": {"quitar": ["apt:gimp"]}}
        inst = {"apt": set(), "snap": set(), "flatpak": set()}
        self.assertEqual(g.calcular_pendientes(self.cfg, self.man, Path("/x"), est, inst, {})["quitar"], [])


class Archivos(unittest.TestCase):
    def test_recoger_sigue_enlaces_y_excluye(self):
        with tempfile.TemporaryDirectory() as d:
            base = Path(d)
            (base / "real/sub").mkdir(parents=True)
            (base / "real/sub/a.txt").write_text("a")
            (base / "real/.git").mkdir()
            (base / "real/.git/HEAD").write_text("x")
            (base / "real/cache").mkdir()
            (base / "real/cache/c").write_text("c")
            (base / "ext").mkdir()
            os.symlink(base / "real", base / "ext/enlace@x")
            os.symlink(base / "ext", base / "ext/enlace@x/bucle")  # no debe colgarse
            (base / ".zshrc").write_text("z")
            res = g.recoger_archivos([".zshrc", "ext", "falta"], g.DEFECTO["archivos"]["excluir"], base)
            self.assertIn(".zshrc", res)
            self.assertIn("ext/enlace@x/sub/a.txt", res)
            self.assertFalse(any(".git" in r or "/cache/" in r for r in res))

    def test_rutas_seguras(self):
        self.assertTrue(g.rel_seguro(".config/x"))
        self.assertFalse(g.rel_seguro("../etc/passwd"))
        self.assertFalse(g.rel_seguro("/etc/passwd"))


class Equivalencias(unittest.TestCase):
    def app(self, nombre, wm="", usable=True):
        return {"nombre": nombre, "wmclass": wm, "ruta": "/x", "usable": usable}

    def test_no_duplica_app_con_otro_formato(self):
        man = {"codename": "otro", "fuentes": [], "llaves": [],
               "apps": {"apt": ["htop"], "snap": [{"nombre": "spotify", "canal": "latest/stable", "classic": False}],
                        "flatpak": [], "deb_sueltos": []},
               "nombres": {"snap:spotify": ["Spotify"]}}
        inst = {"apt": set(), "snap": set(), "flatpak": set()}
        locales = {"spotify.desktop": self.app("Spotify", "spotify")}
        p = g.calcular_pendientes(g.DEFECTO, man, Path("/x"), {}, inst, locales)
        self.assertEqual(p["instalar"], ["apt:htop"])
        self.assertEqual(p["equivalentes"], ["snap:spotify"])
        # Un lanzador roto (su programa no existe) no cuenta como instalada.
        locales = {"spotify.desktop": self.app("Spotify", "spotify", usable=False)}
        p = g.calcular_pendientes(g.DEFECTO, man, Path("/x"), {}, inst, locales)
        self.assertIn("snap:spotify", p["instalar"])

    def test_dock_traduce_lanzadores_y_mantiene_orden(self):
        info = {"md.obsidian.Obsidian.desktop": {"nombre": "Obsidian", "wmclass": "md.obsidian.Obsidian"},
                "spotify_spotify.desktop": {"nombre": "Spotify", "wmclass": "spotify"},
                "nuevo.desktop": {"nombre": "Nuevo", "wmclass": ""}}
        locales = {"org.gnome.Nautilus.desktop": self.app("Archivos"),
                   "obsidian.desktop": self.app("Obsidian", "obsidian"),
                   "spotify.desktop": self.app("Spotify", "spotify")}
        favs = ["org.gnome.Nautilus.desktop", "md.obsidian.Obsidian.desktop",
                "nuevo.desktop", "spotify_spotify.desktop"]
        self.assertEqual(g.mapear_favoritos(favs, info, locales),
                         ["org.gnome.Nautilus.desktop", "obsidian.desktop",
                          "nuevo.desktop", "spotify.desktop"])

    def test_gvariant_ida_y_vuelta(self):
        lista = ["a.desktop", "b c.desktop"]
        self.assertEqual(g.lista_gvariant(g.gvariant_lista(lista)), lista)
        self.assertEqual(g.lista_gvariant("@as []"), [])

    def test_leer_desktop(self):
        with tempfile.TemporaryDirectory() as d:
            p = Path(d) / "x.desktop"
            p.write_text("[Desktop Entry]\nType=Application\nName=Shell\nExec=sh -c true\n"
                         "[Desktop Action n]\nName=Otra\n")
            self.assertEqual(g.leer_desktop(p)["nombre"], "Shell")
            self.assertTrue(g.leer_desktop(p)["usable"])
            p.write_text("[Desktop Entry]\nName=Rota\nExec=/no/existe %U\n")
            self.assertFalse(g.leer_desktop(p)["usable"])


class Grub(unittest.TestCase):
    def test_cfg_generado_es_valido_y_literal(self):
        texto = g.texto_grub_cfg({"GRUB_THEME": "/boot/grub/themes/ROG/theme.txt",
                                  "GRUB_TIMEOUT": "10", "GRUB_TIMEOUT_STYLE": "menu",
                                  "GRUB_COLOR_NORMAL": "light-gray/black"})
        self.assertIn("GRUB_THEME=/boot/grub/themes/ROG/theme.txt", texto)
        self.assertTrue(g.validar_grub_cfg(texto))
        raro = g.texto_grub_cfg({"GRUB_GFXMODE": "$(rm -rf /) 1920x1080"})
        self.assertIn("'$(rm -rf /) 1920x1080'", raro)
        self.assertTrue(g.validar_grub_cfg(raro))

    def test_rechaza_cfg_peligroso(self):
        self.assertFalse(g.validar_grub_cfg("GRUB_CMDLINE_LINUX=$(reboot)"))
        self.assertFalse(g.validar_grub_cfg("rm -rf /"))
        self.assertFalse(g.validar_grub_cfg("GRUB_THEME='a'; reboot"))

    def test_rutas_de_tema(self):
        self.assertTrue(g.ruta_tema_valida("/boot/grub/themes/ROG"))
        self.assertFalse(g.ruta_tema_valida("/boot/grub/themes"))
        self.assertFalse(g.ruta_tema_valida("/boot/grub/themes/../../etc"))
        self.assertFalse(g.ruta_tema_valida("/etc/ROG"))

    def test_grub_solo_pendiente_en_secundario(self):
        man = {"codename": "otro", "fuentes": [], "llaves": [],
               "apps": {"apt": [], "snap": [], "flatpak": [], "deb_sueltos": []},
               "grub": {"ajustes": {"GRUB_TIMEOUT": "10"}, "tema_dir": None, "tema": {}}}
        inst = {"apt": set(), "snap": set(), "flatpak": set()}
        cfg = dict(g.DEFECTO, rol="secundario")
        if not g.GRUB_CFG.exists():
            self.assertEqual(g.calcular_pendientes(cfg, man, Path("/x"), {}, inst, {})["fuentes"], ["grub:tema"])
        cfg = dict(g.DEFECTO, rol="principal")
        self.assertEqual(g.calcular_pendientes(cfg, man, Path("/x"), {}, inst, {})["fuentes"], [])


class Orden(unittest.TestCase):
    def test_manda_el_principal_y_conserva_lo_propio(self):
        principal = ["gemelo", "cursor", "clip", "quick"]
        local = ["twinsync", "anchor", "gemelo", "cursor", "bateria", "clip", "quick"]
        self.assertEqual(g.fusionar_orden(principal, local),
                         ["twinsync", "anchor", "gemelo", "cursor", "bateria", "clip", "quick"])

    def test_sin_cambios_si_el_orden_comun_coincide(self):
        local = ["a", "x", "b", "c"]
        self.assertEqual(g.fusionar_orden(["a", "b", "c"], local), local)

    def test_reordena_lo_comun(self):
        self.assertEqual(g.fusionar_orden(["c", "a", "b"], ["a", "x", "b", "c"]),
                         ["c", "a", "x", "b"])


class JsonLocal(unittest.TestCase):
    PATS = ["*/sensors-header-sensor*", "*/storage-main"]

    def gv(self, obj):
        return g._gvariant_texto(json.dumps(obj, separators=(",", ":")))

    def test_conserva_hardware_local_y_sincroniza_lo_demas(self):
        principal = {"default": {"color": "rojo", "sensors-header-sensor1": '{"path":["k10temp-{$14e3}"]}',
                                 "sensors-header-sensor2": '{"path":["amdgpu"]}', "storage-main": "[default]"}}
        local = {"default": {"color": "azul", "sensors-header-sensor1": '{"path":["k10temp-{$167c}"]}',
                             "storage-main": "[default]"}}
        res = json.loads(g._texto_gvariant(g.fusionar_json_local(self.gv(principal), self.gv(local), self.PATS)))
        self.assertEqual(res["default"]["color"], "rojo")
        self.assertEqual(res["default"]["sensors-header-sensor1"], '{"path":["k10temp-{$167c}"]}')
        self.assertNotIn("sensors-header-sensor2", res["default"])

    def test_sin_cambios_devuelve_el_valor_local_tal_cual(self):
        local = {"default": {"color": "rojo", "sensors-header-sensor1": "x"}}
        principal = {"default": {"color": "rojo", "sensors-header-sensor1": "y"}}
        valor_local = self.gv(local)
        self.assertEqual(g.fusionar_json_local(self.gv(principal), valor_local, self.PATS), valor_local)

    def test_texto_gvariant_ida_y_vuelta(self):
        for texto in ['{"a":"b\\"c"}', "con ' comilla", "salto\nlinea"]:
            self.assertEqual(g._texto_gvariant(g._gvariant_texto(texto)), texto)


class Publicados(unittest.TestCase):
    def test_diferencias_entre_instantaneas(self):
        with tempfile.TemporaryDirectory() as d:
            viejo = g.PUBLICADO
            g.PUBLICADO = Path(d) / "publicado.json"
            try:
                man = {"creado": "t1", "programa": {"gemelo": "a"}, "grub": None,
                       "archivos": {".zshrc": {"sha": "1"}, ".bashrc": {"sha": "2"}},
                       "apps": {"apt": ["htop"], "snap": [], "flatpak": []}}
                primera = g.diferencias_publicadas(man, "[org/x]\na=1\n")
                self.assertTrue(primera["primera"])
                man2 = {"creado": "t2", "programa": {"gemelo": "a"}, "grub": None,
                        "archivos": {".zshrc": {"sha": "9"}},
                        "apps": {"apt": ["htop", "vim"], "snap": [], "flatpak": []}}
                d2 = g.diferencias_publicadas(man2, "[org/x]\na=2\nb=3\n")
                self.assertEqual(d2["archivos"], [".zshrc", ".bashrc (eliminado)"])
                self.assertEqual(d2["ajustes"], ["/org/x/a", "/org/x/b"])
                self.assertEqual(d2["valores"]["/org/x/a"], ["1", "2"])
                self.assertEqual(d2["apps_nuevas"], ["apt:vim"])
                self.assertFalse(d2["programa"])
            finally:
                g.PUBLICADO = viejo


class Cuadricula(unittest.TestCase):
    def app(self, nombre, usable=True):
        return {"nombre": nombre, "wmclass": "", "ruta": "/x", "usable": usable}

    def test_ida_y_vuelta(self):
        paginas = [["a.desktop", "Utilities"], ["b.desktop"]]
        self.assertEqual(g.leer_cuadricula(g.escribir_cuadricula(paginas)), paginas)

    def test_traduce_quita_lo_ausente_y_anade_lo_propio(self):
        info = {"md.obsidian.Obsidian.desktop": {"nombre": "Obsidian", "wmclass": ""}}
        locales = {"obsidian.desktop": self.app("Obsidian"), "vlc.desktop": self.app("VLC"),
                   "solo-aqui.desktop": self.app("Solo aquí"), "en-carpeta.desktop": self.app("X")}
        principal = [["vlc.desktop", "md.obsidian.Obsidian.desktop", "nvidia.desktop", "Utilities"]]
        actual = [["solo-aqui.desktop", "en-carpeta.desktop", "vlc.desktop"]]
        res = g.mapear_cuadricula(principal, info, locales, {"Utilities"}, {"en-carpeta.desktop"}, actual)
        self.assertEqual(res, [["vlc.desktop", "obsidian.desktop", "Utilities", "solo-aqui.desktop"]])

    def test_borra_carpetas_que_ya_no_existen(self):
        nuevas = {"/org/gnome/desktop/app-folders/folder-children": "['A']",
                  "/org/gnome/desktop/app-folders/folders/A/name": "'A'"}
        actuales = dict(nuevas, **{"/org/gnome/desktop/app-folders/folders/B/name": "'Oficina'",
                                   "/org/gnome/desktop/interface/otra": "1"})
        self.assertEqual(g.claves_a_borrar(g.DEFECTO, nuevas, actuales),
                         ["/org/gnome/desktop/app-folders/folders/B/name"])


if __name__ == "__main__":
    unittest.main()
