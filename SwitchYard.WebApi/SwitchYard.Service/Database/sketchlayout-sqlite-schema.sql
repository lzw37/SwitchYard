CREATE TABLE IF NOT EXISTS sketchlayoutscheme (
    Id TEXT PRIMARY KEY NOT NULL,
    OwnerId TEXT NOT NULL,
    OwnerName TEXT NOT NULL,
    Name TEXT NOT NULL,
    Description TEXT NOT NULL DEFAULT '',
    Revision INTEGER NOT NULL DEFAULT 1,
    CreatedAt TEXT NOT NULL,
    UpdatedAt TEXT NOT NULL,
    DocumentJson TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_sketchlayoutscheme_owner ON sketchlayoutscheme(OwnerId,UpdatedAt);

CREATE TABLE IF NOT EXISTS sketchlayoutschememember (
    SchemeID TEXT NOT NULL COLLATE BINARY,
    UserID TEXT NOT NULL COLLATE BINARY,
    PRIMARY KEY (SchemeID,UserID),
    FOREIGN KEY (SchemeID) REFERENCES sketchlayoutscheme(Id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS ix_sketchlayoutschememember_user ON sketchlayoutschememember(UserID,SchemeID);
