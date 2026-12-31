package server

import (
	"net"
	"net/http"
	"strings"
	"sync"
	"time"
)

type ipRateBucket struct {
	tokens   float64
	lastSeen time.Time
}

// ipRateLimiter implements a bounded, memory-safe per-IP token bucket limiter.
type ipRateLimiter struct {
	mu           sync.Mutex
	ratePerSec   float64
	burst        float64
	maxEntries   int
	staleTTL     time.Duration
	lastPrune    time.Time
	buckets      map[string]*ipRateBucket
}

func newIPRateLimiter(ratePerSec, burst float64, maxEntries int) *ipRateLimiter {
	return &ipRateLimiter{
		ratePerSec: ratePerSec,
		burst:      burst,
		maxEntries: maxEntries,
		staleTTL:   10 * time.Minute,
		lastPrune:  time.Now(),
		buckets:    make(map[string]*ipRateBucket),
	}
}

func (l *ipRateLimiter) Allow(ip string) bool {
	now := time.Now()
	l.mu.Lock()
	defer l.mu.Unlock()

	if now.Sub(l.lastPrune) >= time.Minute || len(l.buckets) > l.maxEntries {
		for k, b := range l.buckets {
			if now.Sub(b.lastSeen) > l.staleTTL {
				delete(l.buckets, k)
			}
		}
		if len(l.buckets) > l.maxEntries {
			for k := range l.buckets {
				delete(l.buckets, k)
				if len(l.buckets) <= l.maxEntries/2 {
					break
				}
			}
		}
		l.lastPrune = now
	}

	b, ok := l.buckets[ip]
	if !ok {
		b = &ipRateBucket{tokens: l.burst, lastSeen: now}
		l.buckets[ip] = b
	} else {
		elapsed := now.Sub(b.lastSeen).Seconds()
		if elapsed > 0 {
			b.tokens += elapsed * l.ratePerSec
			if b.tokens > l.burst {
				b.tokens = l.burst
			}
		}
		b.lastSeen = now
	}

	if b.tokens < 1 {
		return false
	}
	b.tokens -= 1
	return true
}

func clientIPFromRequest(r *http.Request) string {
	host, _, err := net.SplitHostPort(strings.TrimSpace(r.RemoteAddr))
	if err == nil && host != "" {
		return host
	}
	if r.RemoteAddr != "" {
		return strings.TrimSpace(r.RemoteAddr)
	}
	return "unknown"
}

