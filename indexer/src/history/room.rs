use std::path::{Path, PathBuf};

use crate::error::{Error, Result};
use crate::history::file::at;

const GIGABYTE: u64 = 1_000_000_000;

/// The room that an index leaves to others on its disk.
#[derive(Debug, Clone)]
pub struct Room {
  pub folder: PathBuf,
  /// In gigabytes. None lets the index fill the disk.
  pub keep_free: Option<u32>,
}

impl Room {
  /// Fails when the disk of the folder has less room left than it must keep.
  pub fn check(&self) -> Result<()> {
    self.check_for(0)
  }

  /// The same for the moment when so many bytes more are written.
  pub fn check_for(&self, bytes: u64) -> Result<()> {
    let Some(keep_free) = self.keep_free.map(u64::from) else {
      return Ok(());
    };
    let free = free_bytes(&self.folder)?;
    if free >= keep_free.saturating_mul(GIGABYTE).saturating_add(bytes) {
      return Ok(());
    }
    Err(Error::NoRoom {
      path: self.folder.clone(),
      free: free / GIGABYTE,
      needed: bytes.div_ceil(GIGABYTE),
      keep_free,
    })
  }
}

// without the blocks that only root may use
fn free_bytes(folder: &Path) -> Result<u64> {
  let disk = rustix::fs::statvfs(folder).map_err(|error| at(folder)(error.into()))?;
  Ok(disk.f_bavail.saturating_mul(disk.f_frsize))
}

#[cfg(test)]
mod tests {
  use super::*;
  use crate::history::file::tests::Folder;

  #[test]
  fn room_ends_where_the_limit_begins() {
    let folder = Folder::create();
    let free = free_bytes(folder.path()).unwrap() / GIGABYTE;
    let free = u32::try_from(free).unwrap();
    let room = |keep_free| Room {
      folder: folder.path().to_owned(),
      keep_free,
    };
    for enough in [None, Some(0), Some(free / 2)] {
      assert!(room(enough).check().is_ok(), "{enough:?}");
    }
    let error = room(Some(u32::MAX)).check().unwrap_err().to_string();
    assert!(error.contains("4294967295 GB must stay free"), "{error}");
    assert!(room(Some(0)).check_for(1).is_ok());
    assert!(room(Some(0)).check_for(u64::MAX).is_err());
    assert!(room(None).check_for(u64::MAX).is_ok());
    let nowhere = Room {
      folder: folder.path().join("missing"),
      keep_free: Some(0),
    };
    assert!(nowhere.check().is_err());
  }
}
