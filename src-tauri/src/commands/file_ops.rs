use serde::Serialize;
use std::fs;
use std::path::Path;

const MAX_PREVIEW_BYTES: u64 = 250 * 1024 * 1024;

#[derive(Serialize, Clone)]
pub struct FileEntry {
    pub name: String,
    pub path: String,
    pub is_dir: bool,
    pub children: Option<Vec<FileEntry>>,
}

#[derive(Serialize)]
pub struct PathInfo {
    pub is_dir: bool,
    pub is_file: bool,
    pub size: u64,
}

#[tauri::command]
pub fn read_dir(path: String, depth: Option<u32>) -> Result<Vec<FileEntry>, String> {
    let max_depth = depth.unwrap_or(1);
    read_dir_recursive(&path, 0, max_depth)
}

fn read_dir_recursive(path: &str, current_depth: u32, max_depth: u32) -> Result<Vec<FileEntry>, String> {
    let dir = fs::read_dir(path).map_err(|error| format!("Failed to read directory: {error}"))?;
    let mut entries = Vec::new();

    for entry in dir {
        let entry = entry.map_err(|error| format!("Failed to read entry: {error}"))?;
        let path_buf = entry.path();
        let metadata = entry
            .metadata()
            .map_err(|error| format!("Failed to read metadata: {error}"))?;
        let is_dir = metadata.is_dir();
        let name = entry.file_name().to_string_lossy().to_string();

        if name.starts_with('.')
            || name == "node_modules"
            || name == "__pycache__"
            || name == "target"
            || name == "dist"
            || name == "build"
            || name == ".git"
        {
            continue;
        }

        let children = if is_dir && current_depth < max_depth {
            Some(read_dir_recursive(
                &path_buf.to_string_lossy(),
                current_depth + 1,
                max_depth,
            )?)
        } else {
            None
        };

        entries.push(FileEntry {
            name,
            path: path_buf.to_string_lossy().to_string(),
            is_dir,
            children,
        });
    }

    entries.sort_by(|left, right| {
        if left.is_dir == right.is_dir {
            left.name.to_lowercase().cmp(&right.name.to_lowercase())
        } else if left.is_dir {
            std::cmp::Ordering::Less
        } else {
            std::cmp::Ordering::Greater
        }
    });

    Ok(entries)
}

#[tauri::command]
pub fn get_path_info(path: String) -> Result<PathInfo, String> {
    let metadata = fs::metadata(&path).map_err(|error| format!("Failed to inspect path: {error}"))?;
    Ok(PathInfo {
        is_dir: metadata.is_dir(),
        is_file: metadata.is_file(),
        size: metadata.len(),
    })
}

#[tauri::command]
pub fn read_file(path: String) -> Result<String, String> {
    fs::read_to_string(&path).map_err(|error| format!("Failed to read file: {error}"))
}

#[tauri::command]
pub fn read_binary_file(path: String) -> Result<Vec<u8>, String> {
    let metadata = fs::metadata(&path).map_err(|error| format!("Failed to inspect file: {error}"))?;
    if metadata.len() > MAX_PREVIEW_BYTES {
        return Err(format!(
            "File is too large to preview (maximum {} MB)",
            MAX_PREVIEW_BYTES / 1024 / 1024
        ));
    }
    fs::read(&path).map_err(|error| format!("Failed to read binary file: {error}"))
}

#[tauri::command]
pub fn write_file(path: String, content: String) -> Result<(), String> {
    if let Some(parent) = Path::new(&path).parent() {
        if !parent.exists() {
            fs::create_dir_all(parent)
                .map_err(|error| format!("Failed to create parent directory: {error}"))?;
        }
    }
    fs::write(&path, content).map_err(|error| format!("Failed to write file: {error}"))
}

#[tauri::command]
pub fn create_file(path: String) -> Result<FileEntry, String> {
    if Path::new(&path).exists() {
        return Err("File already exists".to_string());
    }
    if let Some(parent) = Path::new(&path).parent() {
        if !parent.exists() {
            fs::create_dir_all(parent)
                .map_err(|error| format!("Failed to create parent directory: {error}"))?;
        }
    }
    fs::write(&path, "").map_err(|error| format!("Failed to create file: {error}"))?;

    let name = Path::new(&path)
        .file_name()
        .map(|value| value.to_string_lossy().to_string())
        .unwrap_or_default();

    Ok(FileEntry {
        name,
        path,
        is_dir: false,
        children: None,
    })
}

#[tauri::command]
pub fn create_dir(path: String) -> Result<FileEntry, String> {
    if Path::new(&path).exists() {
        return Err("Directory already exists".to_string());
    }
    fs::create_dir_all(&path).map_err(|error| format!("Failed to create directory: {error}"))?;

    let name = Path::new(&path)
        .file_name()
        .map(|value| value.to_string_lossy().to_string())
        .unwrap_or_default();

    Ok(FileEntry {
        name,
        path,
        is_dir: true,
        children: Some(Vec::new()),
    })
}

#[tauri::command]
pub fn rename_entry(old_path: String, new_path: String) -> Result<(), String> {
    if Path::new(&new_path).exists() {
        return Err("Target already exists".to_string());
    }
    fs::rename(&old_path, &new_path).map_err(|error| format!("Failed to rename: {error}"))
}

#[tauri::command]
pub fn delete_entry(path: String) -> Result<(), String> {
    let target = Path::new(&path);
    if !target.exists() {
        return Err("Path does not exist".to_string());
    }
    if target.is_dir() {
        fs::remove_dir_all(path).map_err(|error| format!("Failed to delete directory: {error}"))
    } else {
        fs::remove_file(path).map_err(|error| format!("Failed to delete file: {error}"))
    }
}
