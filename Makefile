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

# The zip uploaded to extensions.gnome.org. Plain zip rather than
# "gnome-extensions pack", so that CI runners need no GNOME Shell.
# No gschemas.compiled: the shell compiles schemas itself since GNOME 44.
pack:
	mkdir -p dist
	rm -f $(DIST)
	cd src && zip -qr ../$(DIST) . -x 'schemas/gschemas.compiled'
	zip -qj $(DIST) LICENSE
	@unzip -l $(DIST)

# Throwaway GNOME Shell in a window, to try a change without logging out
nested: install
	dbus-run-session -- gnome-shell --devkit --wayland

clean:
	rm -f src/schemas/gschemas.compiled
	rm -f $(DIST)
