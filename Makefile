UUID    := alertmanager-counters@guillaume-gambs.github.io
DEST    := $(HOME)/.local/share/gnome-shell/extensions/$(UUID)
DIST    := dist/$(UUID).shell-extension.zip
PRESET  ?= presets/example.json

.PHONY: all schemas test test-live check install uninstall preset pack nested clean

all: schemas

schemas:
	glib-compile-schemas --strict src/schemas

test:
	gjs -m tests/test_lib.js

# Unit tests plus a live query against one Alertmanager
test-live:
	LIVE_URL=$(or $(LIVE_URL),http://localhost:9093) gjs -m tests/test_lib.js

check:
	@for f in src/*.js src/lib/*.js; do node --check --input-type=module < $$f || exit 1; done
	@echo "syntax ok"

install: schemas
	mkdir -p $(DEST)
	cp -r src/. $(DEST)/
	@echo "Installed in $(DEST)."
	@echo "On Wayland, log out and back in, then: gnome-extensions enable $(UUID)"

uninstall:
	gnome-extensions disable $(UUID) || true
	rm -r -- $(DEST)

# Write the instances and counters of $(PRESET) into your dconf settings
preset: schemas
	gjs -m scripts/load-preset.js src/schemas $(PRESET)

pack: schemas
	mkdir -p dist
	cd src && gnome-extensions pack --force --out-dir=../dist --extra-source=lib .

# Throwaway GNOME Shell in a window, to try a change without logging out
nested: install
	dbus-run-session -- gnome-shell --devkit --wayland

clean:
	rm -f src/schemas/gschemas.compiled
	rm -f $(DIST)
