package app.margin.reader.phone

import android.content.ContentResolver
import android.content.Context
import android.database.Cursor
import android.net.Uri
import java.io.File
import java.io.FileOutputStream

object LegacyDataMigrator {
    private const val AUTHORITY = "app.studyguide.reader.phone.migration"
    private const val LARGE_FILE_BYTES = 40L * 1024 * 1024
    private val SKIP = setOf("lib", "oat", "cache", "code_cache")

    private data class Entry(val path: String, val size: Long, val directory: Boolean)

    fun migrate(context: Context) {
        val root = context.dataDir
        val marker = File(root, "files/studyguide-migrated-v1")
        if (marker.isFile) return
        val resolver = context.contentResolver
        val probe = list(resolver, "") ?: return
        val large = ArrayList<Entry>()
        try {
            copyTree(resolver, root, "", probe, large)
        } catch (error: Exception) {
            android.util.Log.w("LegacyDataMigrator", "Could not copy legacy data: ${error.message}")
            return
        }
        renamePrefs(root)
        marker.parentFile?.mkdirs()
        marker.writeText("migrated at ${System.currentTimeMillis()}\n")
        if (large.isEmpty()) return
        Thread {
            for (entry in large) {
                try {
                    copyFile(resolver, entry.path, File(root, entry.path), entry.size)
                } catch (error: Exception) {
                    android.util.Log.w("LegacyDataMigrator", "Could not copy ${entry.path}: ${error.message}")
                }
            }
        }.start()
    }

    private fun uri(path: String, kind: String): Uri =
        Uri.Builder().scheme("content").authority(AUTHORITY)
            .path(if (path.isEmpty()) "/$kind" else "/$kind/$path").build()

    private fun list(resolver: ContentResolver, relative: String): List<Entry>? {
        val cursor: Cursor = try {
            resolver.query(uri(relative, "list"), arrayOf("path", "size", "dir"), null, null, null)
        } catch (_: Exception) {
            null
        } ?: return null
        val result = ArrayList<Entry>()
        cursor.use {
            val pathIndex = it.getColumnIndex("path")
            val sizeIndex = it.getColumnIndex("size")
            val dirIndex = it.getColumnIndex("dir")
            if (pathIndex < 0 || sizeIndex < 0 || dirIndex < 0) return null
            while (it.moveToNext()) {
                val path = it.getString(pathIndex) ?: continue
                val name = path.substringAfterLast('/')
                if (SKIP.contains(name)) continue
                result.add(Entry(path, it.getLong(sizeIndex), it.getInt(dirIndex) == 1))
            }
        }
        return result
    }

    private fun copyTree(
        resolver: ContentResolver,
        root: File,
        relative: String,
        entries: List<Entry>,
        large: MutableList<Entry>,
    ) {
        for (entry in entries) {
            val target = File(root, entry.path)
            if (entry.directory) {
                target.mkdirs()
                val children = list(resolver, entry.path) ?: emptyList()
                copyTree(resolver, root, entry.path, children, large)
            } else if (entry.size >= LARGE_FILE_BYTES) {
                large.add(entry)
            } else {
                copyFile(resolver, entry.path, target, entry.size)
            }
        }
    }

    private fun copyFile(resolver: ContentResolver, path: String, target: File, expected: Long) {
        if (target.exists()) return
        val stream = resolver.openInputStream(uri(path, "file"))
            ?: throw IllegalStateException("No data for $path")
        target.parentFile?.mkdirs()
        val temp = File(target.absolutePath + ".migrate")
        stream.use { input ->
            FileOutputStream(temp).use { output ->
                val buffer = ByteArray(64 * 1024)
                while (true) {
                    val count = input.read(buffer)
                    if (count < 0) break
                    output.write(buffer, 0, count)
                }
            }
        }
        if (!temp.renameTo(target)) {
            target.delete()
            temp.renameTo(target)
        }
    }

    private fun renamePrefs(root: File) {
        val folder = File(root, "shared_prefs")
        folder.listFiles { file -> file.name.startsWith("studyguide-") && file.extension == "xml" }
            ?.forEach { old ->
                val target = File(folder, "margin-" + old.name.removePrefix("studyguide-"))
                if (target.isFile) old.delete() else old.renameTo(target)
            }
    }
}
