package store

import (
	"crypto/rand"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"time"

	_ "modernc.org/sqlite"
)

var ErrNotFound = errors.New("book not found")
var ErrConflict = errors.New("book version conflict")

type Book map[string]json.RawMessage

type Record struct {
	Version int64 `json:"version"`
	Book    Book  `json:"book"`
}

type Summary struct {
	ID        string `json:"id"`
	Title     string `json:"title"`
	Version   int64  `json:"version"`
	UpdatedAt string `json:"updatedAt"`
}

type Store struct{ db *sql.DB }

var migrations = []string{
	`CREATE TABLE books (
		id TEXT PRIMARY KEY, title TEXT NOT NULL, body TEXT NOT NULL,
		version INTEGER NOT NULL, updated_at TEXT NOT NULL
	)`,
	`CREATE TABLE book_revisions (
		book_id TEXT NOT NULL REFERENCES books(id),
		version INTEGER NOT NULL, body TEXT NOT NULL, saved_at TEXT NOT NULL,
		PRIMARY KEY (book_id, version)
	);
	INSERT INTO book_revisions(book_id, version, body, saved_at)
	SELECT id, version, body, updated_at FROM books`,
	`CREATE TABLE workspace_settings (
		key TEXT PRIMARY KEY, value TEXT NOT NULL
	)`,
	// Existing books keep their complete automatic revision history.
	`ALTER TABLE books ADD COLUMN auto_retention INTEGER NOT NULL DEFAULT 0`,
}

func Open(dir string) (*Store, error) {
	if err := os.MkdirAll(dir, 0700); err != nil {
		return nil, err
	}
	db, err := sql.Open("sqlite", filepath.Join(dir, "workspace.sqlite"))
	if err != nil {
		return nil, err
	}
	// A single connection also serializes migrations and saves within this process.
	db.SetMaxOpenConns(1)
	for _, pragma := range []string{"PRAGMA busy_timeout=5000", "PRAGMA foreign_keys=ON", "PRAGMA journal_mode=WAL", "PRAGMA synchronous=FULL"} {
		if _, err = db.Exec(pragma); err != nil {
			db.Close()
			return nil, err
		}
	}
	if err = migrate(db, migrations); err != nil {
		db.Close()
		return nil, err
	}
	return &Store{db: db}, nil
}

func migrate(db *sql.DB, steps []string) error {
	tx, err := db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	var version int
	if err = tx.QueryRow("PRAGMA user_version").Scan(&version); err != nil {
		return err
	}
	if version > len(steps) {
		return fmt.Errorf("数据库版本 %d 高于程序支持的版本 %d", version, len(steps))
	}
	for i := version; i < len(steps); i++ {
		if _, err = tx.Exec(steps[i]); err != nil {
			return fmt.Errorf("迁移 %d: %w", i+1, err)
		}
		if _, err = tx.Exec(fmt.Sprintf("PRAGMA user_version=%d", i+1)); err != nil {
			return err
		}
	}
	return tx.Commit()
}

func (s *Store) Close() error { return s.db.Close() }

func (s *Store) LastBook() (string, error) {
	var id string
	err := s.db.QueryRow("SELECT value FROM workspace_settings WHERE key='lastBookId'").Scan(&id)
	if errors.Is(err, sql.ErrNoRows) {
		return "", nil
	}
	return id, err
}

func (s *Store) SetLastBook(id string) error {
	if id != "" {
		if _, err := s.Get(id); err != nil {
			return err
		}
	}
	_, err := s.db.Exec("INSERT INTO workspace_settings(key,value) VALUES('lastBookId',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value", id)
	return err
}

func stringField(b Book, key string) string {
	var value string
	_ = json.Unmarshal(b[key], &value)
	return value
}
func setID(b Book, id string) { b["id"], _ = json.Marshal(id) }

func (s *Store) List() ([]Summary, error) {
	rows, err := s.db.Query("SELECT id,title,version,updated_at FROM books ORDER BY updated_at DESC,id")
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Summary{}
	for rows.Next() {
		var v Summary
		if err = rows.Scan(&v.ID, &v.Title, &v.Version, &v.UpdatedAt); err != nil {
			return nil, err
		}
		out = append(out, v)
	}
	return out, rows.Err()
}

func (s *Store) Get(id string) (Record, error) {
	var r Record
	var body string
	err := s.db.QueryRow("SELECT version,body FROM books WHERE id=?", id).Scan(&r.Version, &body)
	if errors.Is(err, sql.ErrNoRows) {
		return r, ErrNotFound
	}
	if err != nil {
		return r, err
	}
	err = json.Unmarshal([]byte(body), &r.Book)
	return r, err
}

func (s *Store) Create(b Book) (Record, error) {
	var bytes [16]byte
	if _, err := rand.Read(bytes[:]); err != nil {
		return Record{}, err
	}
	return s.save(hex.EncodeToString(bytes[:]), 0, b)
}

func (s *Store) Update(id string, version int64, b Book) (Record, error) {
	if version < 1 {
		return Record{}, ErrConflict
	}
	return s.save(id, version, b)
}

func (s *Store) save(id string, previous int64, b Book) (Record, error) {
	if b == nil {
		return Record{}, errors.New("作品必须为对象")
	}
	setID(b, id)
	body, err := json.Marshal(b)
	if err != nil {
		return Record{}, err
	}
	now := time.Now().UTC().Format(time.RFC3339Nano)
	next := previous + 1
	tx, err := s.db.Begin()
	if err != nil {
		return Record{}, err
	}
	defer tx.Rollback()
	if previous == 0 {
		_, err = tx.Exec("INSERT INTO books(id,title,body,version,updated_at,auto_retention) VALUES(?,?,?,?,?,1)", id, stringField(b, "title"), string(body), next, now)
	} else {
		var result sql.Result
		result, err = tx.Exec("UPDATE books SET title=?,body=?,version=?,updated_at=? WHERE id=? AND version=?", stringField(b, "title"), string(body), next, now, id, previous)
		if err == nil {
			n, e := result.RowsAffected()
			if e != nil {
				return Record{}, e
			}
			if n == 0 {
				var exists int
				e = tx.QueryRow("SELECT 1 FROM books WHERE id=?", id).Scan(&exists)
				if errors.Is(e, sql.ErrNoRows) {
					return Record{}, ErrNotFound
				}
				if e != nil {
					return Record{}, e
				}
				return Record{}, ErrConflict
			}
		}
	}
	if err != nil {
		return Record{}, err
	}
	_, err = tx.Exec("INSERT INTO book_revisions(book_id,version,body,saved_at) VALUES(?,?,?,?)", id, next, string(body), now)
	if err != nil {
		return Record{}, err
	}
	// These rows are automatic recovery copies of the whole book. Named snapshots,
	// AI drafts and edits live inside the book body and are never pruned here.
	if next > 8 {
		_, err = tx.Exec(`DELETE FROM book_revisions WHERE book_id=? AND version<=?
			AND EXISTS (SELECT 1 FROM books WHERE id=? AND auto_retention=1)`, id, next-8, id)
		if err != nil {
			return Record{}, err
		}
	}
	if err = tx.Commit(); err != nil {
		return Record{}, err
	}
	return Record{Version: next, Book: b}, nil
}
