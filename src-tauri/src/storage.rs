use serde::Serialize;
use sha2::{Digest, Sha256};
use std::fs;
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};
use tempfile::NamedTempFile;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlanFile {
    pub text: String,
    pub revision: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryEntry {
    pub id: String,
    pub saved_at: u64,
    pub bytes: u64,
}

fn digest(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}

pub fn text_revision(text: &str) -> String {
    digest(text.as_bytes())
}

pub fn read_plan(path: &Path) -> io::Result<PlanFile> {
    let bytes = fs::read(path)?;
    let revision = digest(&bytes);
    let text =
        String::from_utf8(bytes).map_err(|e| io::Error::new(io::ErrorKind::InvalidData, e))?;
    Ok(PlanFile { text, revision })
}

pub fn revision(path: &Path) -> io::Result<String> {
    match fs::read(path) {
        Ok(bytes) => Ok(digest(&bytes)),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok("missing".into()),
        Err(e) => Err(e),
    }
}

fn check_revision(path: &Path, expected: Option<&str>) -> io::Result<()> {
    if expected != Some(revision(path)?.as_str()) {
        return Err(io::Error::other("FILE_CONFLICT: The file changed outside this window, or its previous revision is unknown."));
    }
    Ok(())
}

fn history_dir(path: &Path) -> io::Result<PathBuf> {
    let parent = path
        .parent()
        .ok_or_else(|| io::Error::other("Missing parent directory"))?;
    let name = path
        .file_name()
        .ok_or_else(|| io::Error::other("Missing filename"))?
        .to_string_lossy();
    #[cfg(target_os = "windows")]
    let name = name.to_lowercase();
    Ok(parent.join(".history").join(digest(name.as_bytes())))
}

fn valid_history_id(id: &str) -> bool {
    let Some(stem) = id.strip_suffix(".txt") else {
        return false;
    };
    let Some((stamp, hash)) = stem.split_once('-') else {
        return false;
    };
    !stamp.is_empty()
        && stamp.bytes().all(|b| b.is_ascii_digit())
        && hash.len() == 64
        && hash.bytes().all(|b| b.is_ascii_hexdigit())
}

pub fn list_history(path: &Path) -> io::Result<Vec<HistoryEntry>> {
    let dir = history_dir(path)?;
    let entries = match fs::read_dir(dir) {
        Ok(entries) => entries,
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(vec![]),
        Err(e) => return Err(e),
    };
    let mut result = Vec::new();
    for entry in entries {
        let entry = entry?;
        let id = entry.file_name().to_string_lossy().into_owned();
        if !valid_history_id(&id) || !entry.file_type()?.is_file() {
            continue;
        }
        let saved_at = id
            .split('-')
            .next()
            .and_then(|s| s.parse::<u128>().ok())
            .unwrap_or(0)
            / 1_000_000;
        result.push(HistoryEntry {
            id,
            saved_at: saved_at as u64,
            bytes: entry.metadata()?.len(),
        });
    }
    result.sort_by(|a, b| b.id.cmp(&a.id));
    Ok(result)
}

pub fn read_history(path: &Path, id: &str) -> io::Result<String> {
    if !valid_history_id(id) {
        return Err(io::Error::other("Invalid history entry"));
    }
    let target = history_dir(path)?.join(id);
    if fs::symlink_metadata(&target)?.file_type().is_symlink() {
        return Err(io::Error::other("History links are not supported"));
    }
    fs::read_to_string(target)
}

fn retain_history(path: &Path) {
    if let (Ok(dir), Ok(entries)) = (history_dir(path), list_history(path)) {
        for entry in entries.into_iter().skip(30) {
            let _ = fs::remove_file(dir.join(entry.id));
        }
    }
}

fn safe_filename(name: &str) -> String {
    let cleaned: String = name
        .chars()
        .map(|c| {
            if c.is_control() || matches!(c, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*') {
                '_'
            } else {
                c
            }
        })
        .collect();
    let mut name = cleaned.trim().trim_matches('.').trim().to_string();
    if name.is_empty() {
        name = "plan".to_string();
    }
    let stem = name
        .split('.')
        .next()
        .unwrap_or("")
        .trim()
        .to_ascii_uppercase();
    if matches!(stem.as_str(), "CON" | "PRN" | "AUX" | "NUL")
        || (stem.len() == 4
            && (stem.starts_with("COM") || stem.starts_with("LPT"))
            && matches!(stem.as_bytes()[3], b'1'..=b'9'))
    {
        name.insert(0, '_');
    }
    if !name.to_ascii_lowercase().ends_with(".txt") {
        name.push_str(".txt");
    }
    name
}

fn staged_text(parent: &Path, text: &str) -> io::Result<NamedTempFile> {
    let mut staged = NamedTempFile::new_in(parent)?;
    staged.write_all(text.as_bytes())?;
    staged.as_file().sync_all()?;
    Ok(staged)
}

pub fn save_new_plan(directory: &Path, name: &str, text: &str) -> io::Result<PathBuf> {
    fs::create_dir_all(directory)?;
    let name = safe_filename(name);
    let stem = &name[..name.len() - 4];
    let mut staged = staged_text(directory, text)?;
    for suffix in 1..=10_000 {
        let path = directory.join(if suffix == 1 {
            name.clone()
        } else {
            format!("{stem} ({suffix}).txt")
        });
        match staged.persist_noclobber(&path) {
            Ok(_) => return Ok(path),
            Err(error) if error.error.kind() == io::ErrorKind::AlreadyExists => staged = error.file,
            Err(error) => return Err(error.error),
        }
    }
    Err(io::Error::new(
        io::ErrorKind::AlreadyExists,
        "Too many plans with the same name",
    ))
}

pub fn save_existing_plan(path: &Path, text: &str, expected: Option<&str>) -> io::Result<String> {
    check_revision(path, expected)?;
    let parent = path
        .parent()
        .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidInput, "Missing parent directory"))?;
    let staged = staged_text(parent, text)?;
    // Stage both writes so a failure leaves the current plan intact.
    match fs::read(path) {
        Ok(source) => {
            if source == text.as_bytes() {
                return Ok(digest(&source));
            }
            let mut backup = NamedTempFile::new_in(parent)?;
            backup.write_all(&source)?;
            backup.as_file().sync_all()?;
            let mut backup_name = path.as_os_str().to_os_string();
            backup_name.push(".bak");
            backup
                .persist(PathBuf::from(backup_name))
                .map_err(|error| error.error)?;
            let dir = history_dir(path)?;
            fs::create_dir_all(&dir)?;
            let timestamp = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map_err(io::Error::other)?
                .as_nanos();
            let mut version = NamedTempFile::new_in(&dir)?;
            version.write_all(&source)?;
            version.as_file().sync_all()?;
            version
                .persist_noclobber(dir.join(format!("{timestamp}-{}.txt", digest(&source))))
                .map_err(|error| error.error)?;
        }
        Err(error) if error.kind() == io::ErrorKind::NotFound => {}
        Err(error) => return Err(error),
    }
    check_revision(path, expected)?;
    if expected == Some("missing") {
        staged.persist_noclobber(path).map_err(|error| {
            if error.error.kind() == io::ErrorKind::AlreadyExists {
                io::Error::other("FILE_CONFLICT: Another program created this file.")
            } else {
                error.error
            }
        })?;
    } else {
        staged.persist(path).map_err(|error| error.error)?;
    }
    retain_history(path);
    Ok(digest(text.as_bytes()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn new_plans_never_overwrite_same_named_files() {
        let dir = tempfile::tempdir().unwrap();
        let first = save_new_plan(dir.path(), "day.txt", "first").unwrap();
        let second = save_new_plan(dir.path(), "day.txt", "second").unwrap();
        assert_ne!(first, second);
        assert_eq!(fs::read_to_string(first).unwrap(), "first");
        assert_eq!(fs::read_to_string(second).unwrap(), "second");
    }

    #[test]
    fn replacement_keeps_previous_contents_in_backup() {
        let dir = tempfile::tempdir().unwrap();
        let path = save_new_plan(dir.path(), "day.txt", "first").unwrap();
        let second = save_existing_plan(&path, "second", Some(&revision(&path).unwrap())).unwrap();
        save_existing_plan(&path, "third", Some(&second)).unwrap();
        assert_eq!(fs::read_to_string(path).unwrap(), "third");
        assert_eq!(
            fs::read_to_string(dir.path().join("day.txt.bak")).unwrap(),
            "second"
        );
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 3);
    }

    #[test]
    fn failed_backup_does_not_truncate_current_plan() {
        let dir = tempfile::tempdir().unwrap();
        let path = save_new_plan(dir.path(), "day.txt", "original").unwrap();
        fs::create_dir(dir.path().join("day.txt.bak")).unwrap();
        assert!(save_existing_plan(&path, "replacement", Some(&revision(&path).unwrap())).is_err());
        assert_eq!(fs::read_to_string(path).unwrap(), "original");
    }

    #[test]
    fn filenames_cannot_escape_plans_or_use_device_names() {
        assert_eq!(safe_filename("CON.txt"), "_CON.txt");
        let dir = tempfile::tempdir().unwrap();
        let path = save_new_plan(dir.path(), "../outside", "data").unwrap();
        assert_eq!(path.parent(), Some(dir.path()));
    }

    #[test]
    fn rejects_external_changes_missing_files_and_unknown_revisions() {
        let dir = tempfile::tempdir().unwrap();
        let path = save_new_plan(dir.path(), "day", "original").unwrap();
        let original = revision(&path).unwrap();
        fs::write(&path, "external").unwrap();
        assert!(save_existing_plan(&path, "mine", Some(&original))
            .unwrap_err()
            .to_string()
            .contains("FILE_CONFLICT"));
        assert!(save_existing_plan(&path, "mine", None).is_err());
        assert_eq!(fs::read_to_string(&path).unwrap(), "external");
        fs::remove_file(&path).unwrap();
        assert!(save_existing_plan(&path, "mine", Some(&original)).is_err());
        assert!(!path.exists());
    }

    #[test]
    fn retains_thirty_versions_and_reads_without_changing_current_file() {
        let dir = tempfile::tempdir().unwrap();
        let path = save_new_plan(dir.path(), "day", "0").unwrap();
        for n in 1..=35 {
            save_existing_plan(&path, &n.to_string(), Some(&revision(&path).unwrap())).unwrap();
        }
        let entries = list_history(&path).unwrap();
        assert_eq!(entries.len(), 30);
        assert_eq!(read_history(&path, &entries[0].id).unwrap(), "34");
        assert_eq!(fs::read_to_string(path).unwrap(), "35");
    }

    #[test]
    fn rejects_history_path_traversal() {
        assert!(!valid_history_id("../outside.txt"));
        assert!(!valid_history_id("1-abc.txt"));
    }
}
