// Package gitops reads and writes the Git repositories of GitTargets. Each
// call makes a shallow clone in memory: the hub keeps no checkout.
package gitops

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"path"
	"regexp"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/go-git/go-billy/v5/memfs"
	"github.com/go-git/go-git/v5"
	"github.com/go-git/go-git/v5/config"
	"github.com/go-git/go-git/v5/plumbing"
	"github.com/go-git/go-git/v5/plumbing/filemode"
	"github.com/go-git/go-git/v5/plumbing/object"
	"github.com/go-git/go-git/v5/plumbing/transport"
	"github.com/go-git/go-git/v5/plumbing/transport/client"
	githttp "github.com/go-git/go-git/v5/plumbing/transport/http"
	gitssh "github.com/go-git/go-git/v5/plumbing/transport/ssh"
	"github.com/go-git/go-git/v5/storage/memory"
	"golang.org/x/crypto/ssh"
	"golang.org/x/crypto/ssh/knownhosts"
	"os"

	"github.com/kalik1/galleria/hub/internal/fetch"
	"github.com/kalik1/galleria/hub/internal/sources"
)

// Commit modes.
const (
	ModeDirect      = "Direct"
	ModePullRequest = "PullRequest"
)

const (
	maxFile = 1 << 20
	// maxFiles is what one commit changes at most.
	maxFiles = 500
	// maxTree is how many files one read of a target returns at most.
	maxTree = 5000
	// maxRead is what one read of a target returns at most: the rest is listed as skipped.
	maxRead = 32 << 20
	depth   = 50
)

// ErrConflict means that a file changed in Git since the caller read it.
var ErrConflict = errors.New("changed in Git since you opened it")

func init() {
	// go-git dials with the hub's guarded transport.
	t, err := fetch.Transport(fetch.Options{})
	if err != nil {
		panic(err)
	}
	c := githttp.NewClient(&http.Client{Transport: t, Timeout: 50 * time.Second})
	client.InstallProtocol("https", c)
	client.InstallProtocol("http", c)
	// Neither reaches a server: file:// would read the hub's own disk.
	client.InstallProtocol("file", nil)
	client.InstallProtocol("git", nil)
}

// Service reads and writes targets.
type Service struct {
	Reader *sources.Reader
	// locks: one write at a time per target.
	locks sync.Map
}

// File is a file of the repository.
type File struct {
	Path    string `json:"path"`
	Content string `json:"content"`
}

// Tree is the files under a target's path.
type Tree struct {
	Branch string    `json:"branch"`
	Head   string    `json:"head"`
	Empty  bool      `json:"empty,omitempty"`
	Files  []File    `json:"files"`
	Log    []LogItem `json:"log,omitempty"`
	// Skipped are the files left out: too large, too many, not text, or a
	// link, whose content is only the name of another file.
	Skipped []string `json:"skipped,omitempty"`
	// Pulls are the open pull requests for the branch, when the forge tells.
	Pulls      []Pull `json:"pulls,omitempty"`
	PullsError string `json:"pullsError,omitempty"`
}

// Pull is an open pull request.
type Pull struct {
	Number int       `json:"number"`
	Title  string    `json:"title"`
	URL    string    `json:"url"`
	Author string    `json:"author,omitempty"`
	When   time.Time `json:"when"`
}

// LogItem is a commit.
type LogItem struct {
	SHA     string `json:"sha"`
	Message string `json:"message"`
	Author  string `json:"author"`
	When    string `json:"when"`
}

// Change writes a file, or deletes it when Content is nil.
type Change struct {
	Path    string  `json:"path"`
	Content *string `json:"content"`
	// Base is the content the caller started from; nil when the file was
	// not there. Checked only when Check is set.
	Base  *string `json:"base"`
	Check bool    `json:"check,omitempty"`
}

// CommitRequest is a set of changes made in one commit.
type CommitRequest struct {
	Message string   `json:"message"`
	Body    string   `json:"body,omitempty"`
	Mode    string   `json:"mode,omitempty"`
	Changes []Change `json:"changes"`
}

// CommitResult is what became of them.
type CommitResult struct {
	SHA         string `json:"sha,omitempty"`
	Branch      string `json:"branch"`
	PullRequest string `json:"pullRequest,omitempty"`
	Unchanged   bool   `json:"unchanged,omitempty"`
	// Note says what is left to do by hand.
	Note string `json:"note,omitempty"`
}

type session struct {
	target *sources.GitTarget
	auth   transport.AuthMethod
	token  string
	ca     []byte
	repo   *git.Repository
	empty  bool
}

func (s *Service) open(ctx context.Context, name string) (*session, error) {
	t, err := s.Reader.Target(ctx, name)
	if err != nil {
		return nil, err
	}
	data, err := s.Reader.Secret(ctx, t.Spec.SecretRef)
	if err != nil {
		return nil, err
	}
	se := &session{target: t, ca: []byte(t.Spec.CABundle)}
	if err := checkURL(t.Spec.URL); err != nil {
		return nil, err
	}
	if se.auth, se.token, err = authOf(t.Spec.URL, data); err != nil {
		return nil, err
	}
	repo, err := git.CloneContext(ctx, memory.NewStorage(), memfs.New(), &git.CloneOptions{
		URL: t.Spec.URL, Auth: se.auth, ReferenceName: plumbing.NewBranchReferenceName(t.Spec.Branch),
		SingleBranch: true, Depth: depth, Tags: git.NoTags,
		InsecureSkipTLS: t.Spec.InsecureSkipTLSVerify, CABundle: se.ca,
	})
	switch {
	case errors.Is(err, transport.ErrEmptyRemoteRepository):
		// A repository without a commit: the first one makes the branch.
		if repo, err = git.InitWithOptions(memory.NewStorage(), memfs.New(), git.InitOptions{DefaultBranch: plumbing.NewBranchReferenceName(t.Spec.Branch)}); err != nil {
			return nil, err
		}
		if _, err = repo.CreateRemote(&config.RemoteConfig{Name: "origin", URLs: []string{t.Spec.URL}}); err != nil {
			return nil, err
		}
		se.empty = true
	case errors.Is(err, plumbing.ErrReferenceNotFound), err != nil && strings.Contains(err.Error(), "couldn't find remote ref"):
		return nil, fmt.Errorf("the repository has no branch %q", t.Spec.Branch)
	case err != nil:
		return nil, fmt.Errorf("reading the repository: %w", plain(err))
	}
	se.repo = repo
	return se, nil
}

// plain words the errors people meet most.
func plain(err error) error {
	switch {
	case errors.Is(err, transport.ErrAuthenticationRequired):
		return errors.New("the server asks for credentials (or the repository does not exist)")
	case errors.Is(err, transport.ErrAuthorizationFailed):
		return errors.New("the server refused these credentials")
	case errors.Is(err, transport.ErrRepositoryNotFound):
		return errors.New("the server has no such repository, or these credentials may not see it")
	}
	return err
}

func checkURL(raw string) error {
	ep, err := transport.NewEndpoint(raw)
	if err != nil {
		return err
	}
	switch ep.Protocol {
	case "https", "http", "ssh":
	default:
		return fmt.Errorf("%q is not an https, http or ssh address", raw)
	}
	if ep.Password != "" {
		return errors.New("the address carries a password: put it in the credentials")
	}
	return nil
}

func authOf(raw string, data map[string][]byte) (transport.AuthMethod, string, error) {
	ep, err := transport.NewEndpoint(raw)
	if err != nil {
		return nil, "", err
	}
	token := string(data["password"])
	if ep.Protocol == "ssh" {
		key := data["sshPrivateKey"]
		if len(key) == 0 {
			return nil, "", errors.New("an ssh address needs a private key")
		}
		user := ep.User
		if user == "" {
			user = "git"
		}
		pk, err := gitssh.NewPublicKeys(user, key, "")
		if err != nil {
			return nil, "", fmt.Errorf("the ssh key: %w", err)
		}
		if pk.HostKeyCallback, err = hostKeys(data["knownHosts"]); err != nil {
			return nil, "", err
		}
		return pk, token, nil
	}
	if token == "" && len(data["username"]) == 0 {
		return nil, "", nil
	}
	user := string(data["username"])
	if user == "" {
		// Forges take any name with a token.
		user = "git"
	}
	return &githttp.BasicAuth{Username: user, Password: token}, token, nil
}

// hostKeys checks the server's key. Without known hosts it refuses: a
// silent first contact would hand the key's use to whoever answers.
func hostKeys(known []byte) (ssh.HostKeyCallback, error) {
	if len(bytes.TrimSpace(known)) == 0 {
		return nil, errors.New("an ssh address needs the server's known_hosts line (ssh-keyscan <host>)")
	}
	f, err := os.CreateTemp("", "known-hosts-*")
	if err != nil {
		return nil, err
	}
	defer os.Remove(f.Name())
	defer f.Close()
	if _, err := f.Write(append(known, '\n')); err != nil {
		return nil, err
	}
	return knownhosts.New(f.Name())
}

// Read returns the text files under the target's path.
func (s *Service) Read(ctx context.Context, name string) (*Tree, error) {
	se, err := s.open(ctx, name)
	if err != nil {
		return nil, err
	}
	out := &Tree{Branch: se.target.Spec.Branch, Files: []File{}, Empty: se.empty}
	if se.empty {
		return out, nil
	}
	head, err := se.repo.Head()
	if err != nil {
		return nil, err
	}
	out.Head = head.Hash().String()
	if out.Pulls, err = openPulls(ctx, se); err != nil {
		out.PullsError = err.Error()
	}
	commit, err := se.repo.CommitObject(head.Hash())
	if err != nil {
		return nil, err
	}
	tree, err := commit.Tree()
	if err != nil {
		return nil, err
	}
	prefix := clean(se.target.Spec.Path)
	var total int64
	err = tree.Files().ForEach(func(f *object.File) error {
		if prefix != "" && !strings.HasPrefix(f.Name, prefix+"/") {
			return nil
		}
		if f.Mode == filemode.Symlink || len(out.Files) >= maxTree || f.Size > maxFile || total+f.Size > maxRead {
			out.Skipped = append(out.Skipped, f.Name)
			return nil
		}
		if bin, err := f.IsBinary(); err != nil || bin {
			out.Skipped = append(out.Skipped, f.Name)
			return err
		}
		c, err := f.Contents()
		if err != nil {
			return err
		}
		total += f.Size
		out.Files = append(out.Files, File{Path: f.Name, Content: c})
		return nil
	})
	if err != nil {
		return nil, err
	}
	sort.Slice(out.Files, func(i, j int) bool { return out.Files[i].Path < out.Files[j].Path })
	if iter, err := se.repo.Log(&git.LogOptions{From: head.Hash()}); err == nil {
		// A shallow clone ends where its history does.
		_ = iter.ForEach(func(c *object.Commit) error {
			if len(out.Log) >= 30 {
				return io.EOF
			}
			out.Log = append(out.Log, LogItem{SHA: c.Hash.String(), Message: strings.TrimSpace(c.Message), Author: c.Author.Name, When: c.Author.When.UTC().Format(time.RFC3339)})
			return nil
		})
	}
	return out, nil
}

// Commit writes the changes in one commit by author, on the target's branch
// or, in pull request mode, on a new one.
func (s *Service) Commit(ctx context.Context, name, author string, req CommitRequest) (*CommitResult, error) {
	if strings.TrimSpace(req.Message) == "" {
		return nil, errors.New("a commit needs a message")
	}
	if len(req.Changes) == 0 || len(req.Changes) > maxFiles {
		return nil, fmt.Errorf("a commit holds 1 to %d files", maxFiles)
	}
	l, _ := s.locks.LoadOrStore(name, &sync.Mutex{})
	mu := l.(*sync.Mutex)
	mu.Lock()
	defer mu.Unlock()

	se, err := s.open(ctx, name)
	if err != nil {
		return nil, err
	}
	// A target that asks for review is never committed to directly: a
	// request may choose a pull request on a direct target, not the reverse.
	mode := se.target.Spec.Mode
	switch req.Mode {
	case "", mode:
	case ModePullRequest:
		mode = ModePullRequest
	case ModeDirect:
		return nil, fmt.Errorf("%s takes changes as pull requests only", se.target.Name)
	default:
		return nil, fmt.Errorf("unknown mode %q", req.Mode)
	}
	if se.empty {
		// There is nothing to open a pull request against.
		mode = ModeDirect
	}
	prefix := clean(se.target.Spec.Path)
	wt, err := se.repo.Worktree()
	if err != nil {
		return nil, err
	}
	branch := se.target.Spec.Branch
	if mode == ModePullRequest {
		branch = BranchName(req.Message, time.Now())
		if err := wt.Checkout(&git.CheckoutOptions{Branch: plumbing.NewBranchReferenceName(branch), Create: true}); err != nil {
			return nil, err
		}
	}
	for _, c := range req.Changes {
		p, err := safePath(prefix, c.Path)
		if err != nil {
			return nil, err
		}
		var current *string
		if f, err := wt.Filesystem.Open(p); err == nil {
			b, err := io.ReadAll(f)
			f.Close()
			if err != nil {
				return nil, err
			}
			v := string(b)
			current = &v
		}
		if c.Check && !same(current, c.Base) {
			return nil, fmt.Errorf("%s: %w", p, ErrConflict)
		}
		if c.Content == nil {
			if current != nil {
				if _, err := wt.Remove(p); err != nil {
					return nil, err
				}
			}
			continue
		}
		if len(*c.Content) > maxFile {
			return nil, fmt.Errorf("%s is larger than 1 MiB", p)
		}
		if current != nil && *current == *c.Content {
			continue
		}
		f, err := wt.Filesystem.Create(p)
		if err != nil {
			return nil, err
		}
		_, err = f.Write([]byte(*c.Content))
		if e := f.Close(); err == nil {
			err = e
		}
		if err != nil {
			return nil, err
		}
		if _, err := wt.Add(p); err != nil {
			return nil, err
		}
	}
	st, err := wt.Status()
	if err != nil {
		return nil, err
	}
	if st.IsClean() {
		return &CommitResult{Branch: se.target.Spec.Branch, Unchanged: true}, nil
	}
	msg := strings.TrimSpace(req.Message)
	if b := strings.TrimSpace(req.Body); b != "" {
		msg += "\n\n" + b
	}
	now := time.Now()
	sha, err := wt.Commit(msg, &git.CommitOptions{
		Author:    &object.Signature{Name: author, Email: email(author), When: now},
		Committer: &object.Signature{Name: "Galleria", Email: "galleria@localhost", When: now},
	})
	if err != nil {
		return nil, err
	}
	ref := plumbing.NewBranchReferenceName(branch)
	if err := se.repo.PushContext(ctx, &git.PushOptions{
		RemoteName: "origin", Auth: se.auth, RefSpecs: []config.RefSpec{config.RefSpec(ref + ":" + ref)},
		InsecureSkipTLS: se.target.Spec.InsecureSkipTLSVerify, CABundle: se.ca,
	}); err != nil {
		// In a shallow clone a branch that moved meanwhile shows as a missing object.
		if strings.Contains(err.Error(), "non-fast-forward") || errors.Is(err, plumbing.ErrObjectNotFound) {
			return nil, fmt.Errorf("the branch %s moved meanwhile: %w", branch, ErrConflict)
		}
		return nil, fmt.Errorf("pushing the commit: %w", plain(err))
	}
	res := &CommitResult{SHA: sha.String(), Branch: branch}
	if mode == ModePullRequest {
		u, err := openPullRequest(ctx, se, branch, req)
		res.PullRequest = u
		if err != nil {
			// The branch is there: say so instead of losing it.
			res.Note = fmt.Sprintf("The branch %s is pushed, but the pull request was not opened: %v. Open it on the server.", branch, err)
		}
	}
	return res, nil
}

func same(a, b *string) bool {
	if a == nil || b == nil {
		return a == nil && b == nil
	}
	return *a == *b
}

func clean(p string) string {
	p = strings.Trim(path.Clean("/"+p), "/")
	return p
}

// safePath keeps a change under the target's path, and out of the places
// where a file runs something (.git, the forge's pipelines).
func safePath(prefix, p string) (string, error) {
	c := clean(p)
	if c == "" || strings.Contains(p, "..") || strings.ContainsAny(p, "\\\x00") {
		return "", fmt.Errorf("%q is not a file of the repository", p)
	}
	if prefix != "" && !strings.HasPrefix(c, prefix+"/") {
		return "", fmt.Errorf("%s is outside this target's path (%s)", c, prefix)
	}
	for _, part := range strings.Split(strings.ToLower(c), "/") {
		if part == ".git" || part == ".github" || part == ".gitea" || part == ".forgejo" || strings.HasPrefix(part, ".gitlab-ci") || part == ".gitmodules" {
			return "", fmt.Errorf("Galleria does not write %s", c)
		}
	}
	return c, nil
}

var notSlug = regexp.MustCompile(`[^a-z0-9]+`)

// BranchName names a pull request's branch.
func BranchName(message string, at time.Time) string {
	s := strings.Trim(notSlug.ReplaceAllString(strings.ToLower(message), "-"), "-")
	if len(s) > 40 {
		s = strings.Trim(s[:40], "-")
	}
	return "galleria/" + s + "-" + at.UTC().Format("20060102-150405")
}

func email(user string) string {
	if strings.Contains(user, "@") && !strings.ContainsAny(user, " <>") {
		return user
	}
	s := strings.Trim(notSlug.ReplaceAllString(strings.ToLower(user), "-"), "-")
	return s + "@kubernetes.invalid"
}

// forge is where a target's pull requests are, and how to ask.
type forge struct {
	spec   sources.GitTargetSpec
	url    string
	header http.Header
	client *http.Client
}

func forgeOf(se *session) (*forge, error) {
	spec := se.target.Spec
	if se.token == "" {
		return nil, errors.New("the credentials hold no token")
	}
	ep, err := transport.NewEndpoint(spec.URL)
	if err != nil {
		return nil, err
	}
	full := strings.TrimSuffix(strings.Trim(ep.Path, "/"), ".git")
	scheme := "https"
	if ep.Protocol == "http" {
		scheme = "http"
	}
	host := ep.Host
	if ep.Port != 0 && ep.Protocol != "ssh" {
		host = fmt.Sprintf("%s:%d", ep.Host, ep.Port)
	}
	base := strings.TrimRight(spec.APIURL, "/")
	f := &forge{spec: spec, header: http.Header{"User-Agent": {"galleria-hub"}}}
	switch spec.Provider {
	case "GitHub":
		if base == "" {
			base = "https://api.github.com"
			if ep.Host != "github.com" {
				base = scheme + "://" + host + "/api/v3"
			}
		}
		f.url = base + "/repos/" + full + "/pulls"
		f.header.Set("Authorization", "Bearer "+se.token)
		f.header.Set("Accept", "application/vnd.github+json")
	case "GitLab":
		if base == "" {
			base = scheme + "://" + host + "/api/v4"
		}
		f.url = base + "/projects/" + url.PathEscape(full) + "/merge_requests"
		f.header.Set("PRIVATE-TOKEN", se.token)
	case "Gitea":
		if base == "" {
			base = scheme + "://" + host + "/api/v1"
		}
		f.url = base + "/repos/" + full + "/pulls"
		f.header.Set("Authorization", "token "+se.token)
	default:
		return nil, errors.New("the target's provider is Generic, which has no pull requests")
	}
	f.client, err = fetch.Client(fetch.Options{CABundle: se.ca, Insecure: spec.InsecureSkipTLSVerify, Timeout: 20 * time.Second})
	if err != nil {
		return nil, err
	}
	// net/http forwards custom headers (GitLab's PRIVATE-TOKEN) on a
	// redirect to another host: follow none that leaves the forge.
	f.client.CheckRedirect = func(r *http.Request, via []*http.Request) error {
		if len(via) >= 5 || r.URL.Host != via[0].URL.Host || r.URL.Scheme != via[0].URL.Scheme {
			return http.ErrUseLastResponse
		}
		return nil
	}
	return f, nil
}

func (f *forge) do(ctx context.Context, method, query string, body, into any) error {
	var rd io.Reader
	if body != nil {
		b, err := json.Marshal(body)
		if err != nil {
			return err
		}
		rd = bytes.NewReader(b)
	}
	r, err := http.NewRequestWithContext(ctx, method, f.url+query, rd)
	if err != nil {
		return err
	}
	r.Header = f.header.Clone()
	if body != nil {
		r.Header.Set("Content-Type", "application/json")
	}
	res, err := f.client.Do(r)
	if err != nil {
		return err
	}
	defer res.Body.Close()
	ans, err := io.ReadAll(io.LimitReader(res.Body, 4<<20))
	if err != nil {
		return err
	}
	if res.StatusCode/100 != 2 {
		var m struct{ Message any }
		_ = json.Unmarshal(ans, &m)
		return fmt.Errorf("the server answered %s: %v", res.Status, m.Message)
	}
	return json.Unmarshal(ans, into)
}

// pull is a pull request as GitHub and Gitea, or GitLab, describe it.
type pull struct {
	Number    int       `json:"number"`
	IID       int       `json:"iid"`
	Title     string    `json:"title"`
	HTMLURL   string    `json:"html_url"`
	WebURL    string    `json:"web_url"`
	CreatedAt time.Time `json:"created_at"`
	User      struct {
		Login string `json:"login"`
	} `json:"user"`
	Author struct {
		Name string `json:"name"`
	} `json:"author"`
	Base struct {
		Ref string `json:"ref"`
	} `json:"base"`
	TargetBranch string `json:"target_branch"`
}

// openPullRequest asks the forge for one.
func openPullRequest(ctx context.Context, se *session, branch string, req CommitRequest) (string, error) {
	f, err := forgeOf(se)
	if err != nil {
		return "", err
	}
	body := map[string]any{"title": strings.TrimSpace(req.Message)}
	if f.spec.Provider == "GitLab" {
		body["source_branch"], body["target_branch"], body["description"], body["remove_source_branch"] = branch, f.spec.Branch, req.Body, true
	} else {
		body["head"], body["base"], body["body"] = branch, f.spec.Branch, req.Body
	}
	var p pull
	if err := f.do(ctx, http.MethodPost, "", body, &p); err != nil {
		return "", err
	}
	return p.HTMLURL + p.WebURL, nil
}

// openPulls lists the pull requests that wait for the target's branch.
func openPulls(ctx context.Context, se *session) ([]Pull, error) {
	if p := se.target.Spec.Provider; p == "" || p == "Generic" || se.token == "" {
		return nil, nil
	}
	f, err := forgeOf(se)
	if err != nil {
		return nil, err
	}
	ctx, cancel := context.WithTimeout(ctx, 8*time.Second)
	defer cancel()
	q := "?state=open&limit=50&per_page=50"
	if f.spec.Provider == "GitLab" {
		q = "?state=opened&per_page=50"
	}
	var l []pull
	if err := f.do(ctx, http.MethodGet, q, nil, &l); err != nil {
		return nil, err
	}
	out := []Pull{}
	for _, p := range l {
		if p.Base.Ref+p.TargetBranch != f.spec.Branch {
			continue
		}
		out = append(out, Pull{Number: p.Number + p.IID, Title: p.Title, URL: p.HTMLURL + p.WebURL, Author: p.User.Login + p.Author.Name, When: p.CreatedAt})
	}
	return out, nil
}
