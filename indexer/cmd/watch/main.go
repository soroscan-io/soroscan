package main

import (
	"context"
	"errors"
	"fmt"
	"log"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/soroscan-io/soroscan/indexer/internal/store"
	"github.com/soroscan-io/soroscan/indexer/internal/watch"
)

const (
	checkInterval = time.Minute
	checkTimeout  = 30 * time.Second
)

func main() {
	if err := run(); err != nil {
		fmt.Fprintln(os.Stderr, "watch:", err)
		os.Exit(1)
	}
}

func run() error {
	databaseURL, alertURL := os.Getenv("DATABASE_URL"), os.Getenv("ALERT_URL")
	if databaseURL == "" || alertURL == "" {
		return errors.New("DATABASE_URL and ALERT_URL must be set")
	}
	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()

	pool, err := pgxpool.New(ctx, databaseURL)
	if err != nil {
		return fmt.Errorf("connect: %w", err)
	}
	defer pool.Close()

	notifier := watch.NewWebhook(alertURL, &http.Client{Timeout: 15 * time.Second})
	watcher := watch.New(store.New(pool), notifier, time.Now)
	ticker := time.NewTicker(checkInterval)
	defer ticker.Stop()
	for {
		checkCtx, cancel := context.WithTimeout(ctx, checkTimeout)
		if err := watcher.Check(checkCtx); err != nil {
			log.Printf("watch: %v", err)
		}
		cancel()
		select {
		case <-ctx.Done():
			return nil
		case <-ticker.C:
		}
	}
}
