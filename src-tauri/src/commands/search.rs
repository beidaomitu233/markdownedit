use serde::Serialize;
use std::fs;
use walkdir::WalkDir;

#[derive(Serialize, Clone)]
pub struct SearchResult {
    pub file_path: String,
    pub file_name: String,
    pub line_number: usize,
    pub line_content: String,
    pub match_start: usize,
    pub match_end: usize,
}

#[tauri::command]
pub fn search_in_files(
    dir: String,
    query: String,
    file_pattern: Option<String>,
    max_results: Option<usize>,
) -> Result<Vec<SearchResult>, String> {
    let max = max_results.unwrap_or(100);
    let pattern = file_pattern.unwrap_or_else(|| "*.md".to_string());
    let mut results: Vec<SearchResult> = Vec::new();
    let query_lower = query.to_lowercase();

    let extensions: Vec<&str> = pattern
        .split(',')
        .map(|s| s.trim().trim_start_matches('*').trim_start_matches('.'))
        .collect();

    for entry in WalkDir::new(&dir)
        .follow_links(false)
        .into_iter()
        .filter_map(|e| e.ok())
    {
        if results.len() >= max {
            break;
        }

        let path = entry.path();

        // Skip hidden dirs and node_modules
        if let Some(name) = path.file_name().and_then(|n| n.to_str()) {
            if name.starts_with('.') || name == "node_modules" || name == "__pycache__" {
                continue;
            }
        }

        if !path.is_file() {
            continue;
        }

        // Filter by extension
        let ext = path.extension().and_then(|e| e.to_str()).unwrap_or("");
        if !extensions.is_empty() && !extensions.contains(&ext) && pattern != "*" {
            continue;
        }

        // Read file and search
        let content = match fs::read_to_string(path) {
            Ok(c) => c,
            Err(_) => continue, // Skip binary files
        };

        for (line_idx, line) in content.lines().enumerate() {
            if results.len() >= max {
                break;
            }
            let line_lower = line.to_lowercase();
            if let Some(pos) = line_lower.find(&query_lower) {
                results.push(SearchResult {
                    file_path: path.to_string_lossy().to_string(),
                    file_name: path
                        .file_name()
                        .map(|n| n.to_string_lossy().to_string())
                        .unwrap_or_default(),
                    line_number: line_idx + 1,
                    line_content: line.trim().to_string(),
                    match_start: pos,
                    match_end: pos + query.len(),
                });
            }
        }
    }

    Ok(results)
}
