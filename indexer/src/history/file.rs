use std::ffi::OsString;
use std::fs::File;
use std::io::{BufWriter, Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};

use sha2::{Digest, Sha256};

use crate::error::{Error, Result};

/// A file that gets its name only once it is complete and on disk, so a file
/// that has the name is always whole.
pub struct NewFile {
  path: PathBuf,
  temporary: PathBuf,
  out: BufWriter<File>,
  hasher: Sha256,
  bytes: u64,
}

/// Size and SHA-256 of a finished file.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Seal {
  pub bytes: u64,
  pub sha256: [u8; 32],
}

impl NewFile {
  pub fn create(path: PathBuf) -> Result<Self> {
    let mut temporary = OsString::from(&path);
    temporary.push(".tmp");
    let temporary = PathBuf::from(temporary);
    let file = File::create(&temporary).map_err(at(&temporary))?;
    Ok(Self {
      path,
      temporary,
      out: BufWriter::with_capacity(1 << 20, file),
      hasher: Sha256::new(),
      bytes: 0,
    })
  }

  pub fn write(&mut self, bytes: &[u8]) -> Result<()> {
    self.hasher.update(bytes);
    self.bytes = self.bytes.saturating_add(length(bytes));
    self.out.write_all(bytes).map_err(at(&self.temporary))
  }

  /// Bytes written so far, which is where the next ones will stand.
  pub fn position(&self) -> u64 {
    self.bytes
  }

  pub fn finish(mut self) -> Result<Seal> {
    self.out.flush().map_err(at(&self.temporary))?;
    let file = self.out.get_ref();
    file.sync_all().map_err(at(&self.temporary))?;
    std::fs::rename(&self.temporary, &self.path).map_err(at(&self.path))?;
    sync_folder_of(&self.path)?;
    Ok(Seal {
      bytes: self.bytes,
      sha256: self.hasher.finalize().into(),
    })
  }
}

/// Reads what a file holds from `start` on, at most `bytes` of it.
pub fn seal_of(path: &Path, start: u64, bytes: u64) -> Result<Seal> {
  let mut hasher = Sha256::new();
  let mut read = || {
    let mut file = File::open(path)?;
    file.seek(SeekFrom::Start(start))?;
    std::io::copy(&mut file.take(bytes), &mut hasher)
  };
  let bytes = read().map_err(at(path))?;
  Ok(Seal {
    bytes,
    sha256: hasher.finalize().into(),
  })
}

/// A new name is safe only once the folder that holds it is on disk too.
pub fn sync_folder_of(path: &Path) -> Result<()> {
  let folder = path
    .parent()
    .filter(|folder| !folder.as_os_str().is_empty())
    .unwrap_or(Path::new("."));
  File::open(folder)
    .and_then(|folder| folder.sync_all())
    .map_err(at(folder))
}

/// Names the file in an input or output error.
pub fn at(path: &Path) -> impl Fn(std::io::Error) -> Error {
  let path = path.to_owned();
  move |source| Error::File {
    path: path.clone(),
    source,
  }
}

pub fn length(bytes: &[u8]) -> u64 {
  u64::try_from(bytes.len()).unwrap_or(u64::MAX)
}

#[cfg(test)]
pub mod tests {
  use super::*;
  use std::collections::BTreeMap;
  use std::sync::atomic::{AtomicU32, Ordering};

  static NEXT: AtomicU32 = AtomicU32::new(0);

  /// A folder of its own for one test, removed at its end.
  pub struct Folder(PathBuf);

  impl Folder {
    pub fn create() -> Self {
      let number = NEXT.fetch_add(1, Ordering::Relaxed);
      let name = format!("history-test-{}-{number}", std::process::id());
      let path = std::env::temp_dir().join(name);
      std::fs::create_dir_all(&path).unwrap();
      Self(path)
    }

    pub fn path(&self) -> &Path {
      &self.0
    }

    pub fn write(&self, files: &BTreeMap<PathBuf, Vec<u8>>) {
      for (name, bytes) in files {
        let path = self.0.join(name);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, bytes).unwrap();
      }
    }

    /// Every file in it, also in folders below, with its bytes.
    pub fn files(&self) -> BTreeMap<PathBuf, Vec<u8>> {
      let mut files = BTreeMap::new();
      let mut folders = vec![self.0.clone()];
      while let Some(folder) = folders.pop() {
        for entry in std::fs::read_dir(folder).unwrap() {
          let path = entry.unwrap().path();
          if path.is_dir() {
            folders.push(path);
          } else {
            let name = path.strip_prefix(&self.0).unwrap().to_owned();
            files.insert(name, std::fs::read(path).unwrap());
          }
        }
      }
      files
    }
  }

  impl Drop for Folder {
    fn drop(&mut self) {
      std::fs::remove_dir_all(&self.0).unwrap();
    }
  }

  #[test]
  fn a_file_has_its_name_only_when_it_is_whole() {
    let folder = Folder::create();
    let path = folder.path().join("rows");
    let mut file = NewFile::create(path.clone()).unwrap();
    file.write(b"abc").unwrap();
    assert!(!path.exists());
    let seal = file.finish().unwrap();
    assert_eq!(std::fs::read(&path).unwrap(), b"abc");
    assert_eq!(seal.bytes, 3);
    assert_eq!(seal.sha256[..4], [0xba, 0x78, 0x16, 0xbf]);
    assert_eq!(seal_of(&path, 0, 99).unwrap(), seal);
    std::fs::write(&path, b"xabcx").unwrap();
    assert_eq!(seal_of(&path, 1, 3).unwrap(), seal);
    assert_ne!(seal_of(&path, 0, 3).unwrap(), seal);
  }
}
