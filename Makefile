.DEFAULT_GOAL := serve

HOST ?= 127.0.0.1
PORT ?= 8000

.PHONY: serve build deploy preview install audit format format-check lint lint-fix test check demo screenshot

serve:
	pnpm run dev --host "$(HOST)" --port "$(PORT)"

build:
	pnpm run build

deploy:
	git pull --ff-only
	$(MAKE) install
	$(MAKE) build

preview: build
	pnpm run preview --host "$(HOST)" --port "$(PORT)"

install:
	pnpm install --frozen-lockfile

audit:
	pnpm audit

format:
	pnpm run format

format-check:
	pnpm run format:check

lint:
	pnpm run lint

lint-fix:
	pnpm run lint:fix

test:
	pnpm run test

check:
	pnpm run check

demo: build
	pnpm run demo

screenshot: build
	pnpm exec playwright install chromium
	pnpm run screenshot
