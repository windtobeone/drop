package server

import (
	"fmt"
	"net"
	"sort"
	"strings"
)

// DetectLANURLs inspects local network interfaces and builds reachable LAN URLs.
func DetectLANURLs(addr string, hasTLS bool, publicURL string) []string {
	scheme := "http"
	if hasTLS {
		scheme = "https"
	}

	port := extractPort(addr)
	urls := make([]string, 0, 4)
	seen := make(map[string]struct{})

	add := func(u string) {
		if u == "" {
			return
		}
		if _, ok := seen[u]; !ok {
			seen[u] = struct{}{}
			urls = append(urls, u)
		}
	}

	if publicURL != "" {
		add(strings.TrimRight(publicURL, "/"))
		// When DROP_PUBLIC_URL is explicitly configured (reverse proxy / NAT), avoid exposing internal host NIC IPs.
		return urls
	}

	if host, _, err := net.SplitHostPort(addr); err == nil {
		h := strings.ToLower(strings.TrimSpace(host))
		if h == "127.0.0.1" || h == "localhost" || h == "::1" {
			add(formatHostPortURL(scheme, h, port))
			return urls
		}
	}

	ifaces, err := net.Interfaces()
	if err != nil {
		return urls
	}

	type cand struct {
		ip       string
		priority int
	}
	var cands []cand

	for _, iface := range ifaces {
		if iface.Flags&net.FlagUp == 0 || iface.Flags&net.FlagLoopback != 0 {
			continue
		}
		nameLower := strings.ToLower(iface.Name)
		addrs, err := iface.Addrs()
		if err != nil {
			continue
		}
		for _, a := range addrs {
			ipNet, ok := a.(*net.IPNet)
			if !ok {
				continue
			}
			ip := ipNet.IP.To4()
			if ip == nil || ip.IsLoopback() || ip.IsLinkLocalUnicast() {
				continue
			}
			prio := 10
			// De-prioritize container bridge interfaces so primary LAN NIC comes first.
			if strings.HasPrefix(nameLower, "docker") || strings.HasPrefix(nameLower, "br-") || strings.HasPrefix(nameLower, "veth") || strings.HasPrefix(nameLower, "virbr") {
				prio = 50
			} else if isPrivateLAN(ip) {
				prio = 1
			}
			cands = append(cands, cand{ip: ip.String(), priority: prio})
		}
	}

	sort.Slice(cands, func(i, j int) bool {
		if cands[i].priority != cands[j].priority {
			return cands[i].priority < cands[j].priority
		}
		return cands[i].ip < cands[j].ip
	})

	hasPrimaryNIC := false
	for _, c := range cands {
		if c.priority < 50 {
			hasPrimaryNIC = true
			break
		}
	}

	for _, c := range cands {
		if hasPrimaryNIC && c.priority >= 50 {
			continue
		}
		add(formatHostPortURL(scheme, c.ip, port))
	}
	return urls
}

func extractPort(addr string) string {
	_, port, err := net.SplitHostPort(addr)
	if err != nil {
		return "8080"
	}
	return port
}

func formatHostPortURL(scheme, ip, port string) string {
	if (scheme == "http" && port == "80") || (scheme == "https" && port == "443") {
		return fmt.Sprintf("%s://%s", scheme, ip)
	}
	return fmt.Sprintf("%s://%s:%s", scheme, ip, port)
}

func isPrivateLAN(ip net.IP) bool {
	if ip[0] == 192 && ip[1] == 168 {
		return true
	}
	if ip[0] == 10 {
		return true
	}
	if ip[0] == 172 && ip[1] >= 16 && ip[1] <= 31 {
		return true
	}
	return false
}

