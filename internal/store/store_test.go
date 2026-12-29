package store

import (
	"database/sql"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
)

func testBook(title, text string) Book {
	t, _ := json.Marshal(title)
	d, _ := json.Marshal(map[string]string{"text": text})
	return Book{"title": t, "draft": d}
}

func TestIsolationAndReopen(t *testing.T) {
	dir := t.TempDir()
	s, err := Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	a, err := s.Create(testBook("同名", "甲"))
	if err != nil {
		t.Fatal(err)
	}
	b, err := s.Create(testBook("同名", "乙"))
	if err != nil {
		t.Fatal(err)
	}
	if stringField(a.Book, "id") == stringField(b.Book, "id") {
		t.Fatal("IDs must differ")
	}
	a.Book["cursor"] = json.RawMessage(`{"start":2}`)
	a, err = s.Update(stringField(a.Book, "id"), a.Version, a.Book)
	if err != nil {
		t.Fatal(err)
	}
	if err = s.Close(); err != nil {
		t.Fatal(err)
	}
	s, err = Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	ar, err := s.Get(stringField(a.Book, "id"))
	if err != nil || string(ar.Book["cursor"]) != `{"start":2}` {
		t.Fatalf("A: %+v %v", ar, err)
	}
	br, err := s.Get(stringField(b.Book, "id"))
	if err != nil || string(br.Book["draft"]) != `{"text":"乙"}` {
		t.Fatalf("B: %+v %v", br, err)
	}
}

func TestCompareAndSwap(t *testing.T) {
	s, err := Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	r, err := s.Create(testBook("书", "初稿"))
	if err != nil {
		t.Fatal(err)
	}
	id := stringField(r.Book, "id")
	var wg sync.WaitGroup
	results := make(chan error, 2)
	for _, text := range []string{"甲", "乙"} {
		wg.Add(1)
		go func(text string) {
			defer wg.Done()
			_, e := s.Update(id, 1, testBook("书", text))
			results <- e
		}(text)
	}
	wg.Wait()
	close(results)
	success, conflict := 0, 0
	for e := range results {
		if e == nil {
			success++
		} else if errors.Is(e, ErrConflict) {
			conflict++
		} else {
			t.Fatal(e)
		}
	}
	if success != 1 || conflict != 1 {
		t.Fatalf("success=%d conflict=%d", success, conflict)
	}
	r, err = s.Get(id)
	if err != nil || r.Version != 2 {
		t.Fatalf("record: %+v %v", r, err)
	}
	var count int
	if err = s.db.QueryRow("SELECT count(*) FROM book_revisions WHERE book_id=?", id).Scan(&count); err != nil || count != 2 {
		t.Fatalf("revisions=%d err=%v", count, err)
	}
}

func TestMigrationFailureRollsBack(t *testing.T) {
	path := filepath.Join(t.TempDir(), "legacy.sqlite")
	db, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if err = migrate(db, migrations[:1]); err != nil {
		t.Fatal(err)
	}
	_, err = db.Exec("INSERT INTO books VALUES(?,?,?,?,?)", "old", "旧书", `{"id":"old"}`, 1, "today")
	if err != nil {
		t.Fatal(err)
	}
	bad := []string{migrations[0], "CREATE TABLE interrupted(x); INVALID SQL"}
	if err = migrate(db, bad); err == nil {
		t.Fatal("expected failed migration")
	}
	var version, count int
	if err = db.QueryRow("PRAGMA user_version").Scan(&version); err != nil || version != 1 {
		t.Fatalf("version=%d err=%v", version, err)
	}
	if err = db.QueryRow("SELECT count(*) FROM sqlite_master WHERE name='interrupted'").Scan(&count); err != nil || count != 0 {
		t.Fatalf("rollback count=%d err=%v", count, err)
	}
	var title string
	if err = db.QueryRow("SELECT title FROM books WHERE id='old'").Scan(&title); err != nil || title != "旧书" {
		t.Fatalf("title=%q err=%v", title, err)
	}
	if err = migrate(db, migrations); err != nil {
		t.Fatal(err)
	}
	if err = db.QueryRow("SELECT count(*) FROM book_revisions WHERE book_id='old'").Scan(&count); err != nil || count != 1 {
		t.Fatalf("backfill count=%d err=%v", count, err)
	}
}

func TestUnwritableLocationFails(t *testing.T) {
	path := filepath.Join(t.TempDir(), "not-a-directory")
	if err := os.WriteFile(path, []byte("occupied"), 0600); err != nil {
		t.Fatal(err)
	}
	if s, err := Open(path); err == nil {
		s.Close()
		t.Fatal("expected directory error")
	}
}

func TestAutomaticRetentionPreservesExistingBooksAndNamedVersions(t *testing.T) {
	dbDir := t.TempDir()
	s, err := Open(dbDir)
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	// Simulate a book created before retention was introduced.
	_, err = s.db.Exec("INSERT INTO books(id,title,body,version,updated_at,auto_retention) VALUES(?,?,?,?,?,0)",
		"legacy", "旧书", `{"id":"legacy","title":"旧书"}`, 1, "today")
	if err != nil {
		t.Fatal(err)
	}
	_, err = s.db.Exec("INSERT INTO book_revisions VALUES(?,?,?,?)", "legacy", 1, `{"id":"legacy"}`, "today")
	if err != nil {
		t.Fatal(err)
	}
	created, err := s.Create(testBook("新书", "正文"))
	if err != nil {
		t.Fatal(err)
	}
	id := stringField(created.Book, "id")
	for version := int64(1); version < 12; version++ {
		b := testBook("新书", "新正文")
		b["versions"] = json.RawMessage(`[{"name":"命名快照","text":"保留"},{"kind":"ai","text":"样稿"},{"kind":"manual","text":"手改"}]`)
		if _, err = s.Update(id, version, b); err != nil {
			t.Fatal(err)
		}
		if _, err = s.Update("legacy", version, testBook("旧书", "旧正文")); err != nil {
			t.Fatal(err)
		}
	}
	var count, min int
	if err = s.db.QueryRow("SELECT count(*),min(version) FROM book_revisions WHERE book_id=?", id).Scan(&count, &min); err != nil || count != 8 || min != 5 {
		t.Fatalf("new recovery copies count=%d min=%d err=%v", count, min, err)
	}
	if err = s.db.QueryRow("SELECT count(*) FROM book_revisions WHERE book_id='legacy'").Scan(&count); err != nil || count != 12 {
		t.Fatalf("legacy recovery copies count=%d err=%v", count, err)
	}
	record, err := s.Get(id)
	if err != nil || !strings.Contains(string(record.Book["versions"]), "命名快照") ||
		!strings.Contains(string(record.Book["versions"]), "样稿") || !strings.Contains(string(record.Book["versions"]), "手改") {
		t.Fatalf("named versions missing: %+v %v", record, err)
	}
}
