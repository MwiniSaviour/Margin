#include <jni.h>

#include "llama.h"
#include "ggml.h"

#include <algorithm>
#include <atomic>
#include <cstdint>
#include <cstring>
#include <cstdio>
#include <limits>
#include <mutex>
#include <stdexcept>
#include <string>
#include <unordered_map>
#include <vector>

namespace {

JavaVM * g_vm = nullptr;

void log_marker(const char * line) {
    if (g_vm == nullptr) return;
    JNIEnv * env = nullptr;
    bool attached = false;
    if (g_vm->GetEnv(reinterpret_cast<void **>(&env), JNI_VERSION_1_6) != JNI_OK) {
        if (g_vm->AttachCurrentThread(&env, nullptr) != JNI_OK) return;
        attached = true;
    }
    jclass type = env->FindClass("app/studyguide/reader/phone/LlamaEngine");
    if (type != nullptr) {
        jmethodID method = env->GetStaticMethodID(type, "nativeLog", "(Ljava/lang/String;)V");
        if (method != nullptr) {
            jstring text = env->NewStringUTF(line);
            if (text != nullptr) {
                env->CallStaticVoidMethod(type, method, text);
                env->DeleteLocalRef(text);
            }
        }
        env->DeleteLocalRef(type);
    }
    if (env->ExceptionCheck()) env->ExceptionClear();
    if (attached) g_vm->DetachCurrentThread();
}

extern "C" JNIEXPORT jint JNICALL JNI_OnLoad(JavaVM * vm, void *) {
    g_vm = vm;
    return JNI_VERSION_1_6;
}

struct Session {
    llama_model * model = nullptr;
    llama_context * context = nullptr;
    llama_sampler * sampler = nullptr;
};

std::mutex sessions_mutex;
std::unordered_map<jlong, Session> sessions;
std::unordered_map<jlong, std::atomic<bool> *> cancel_flags;
std::atomic<jlong> next_handle{1};
std::atomic<int> backend_users{0};

void throw_java(JNIEnv * env, const char * class_name, const char * message) {
    jclass type = env->FindClass(class_name);
    if (type != nullptr) {
        env->ThrowNew(type, message);
        env->DeleteLocalRef(type);
    }
}

struct Callbacks {
    jmethodID delta = nullptr;
    jmethodID done = nullptr;
    jmethodID error = nullptr;
};

Callbacks callback_methods(JNIEnv * env, jobject callback) {
    Callbacks methods;
    jclass type = env->GetObjectClass(callback);
    if (type == nullptr) return methods;
    methods.delta = env->GetMethodID(type, "onDelta", "(Ljava/lang/String;)V");
    methods.done = env->GetMethodID(type, "onDone", "()V");
    methods.error = env->GetMethodID(type, "onError", "(Ljava/lang/String;)V");
    env->DeleteLocalRef(type);
    return methods;
}

void notify(JNIEnv * env, jobject callback, jmethodID method, const char * message) {
    if (method == nullptr || callback == nullptr) return;
    if (message == nullptr) {
        env->CallVoidMethod(callback, method);
        return;
    }
    jstring value = env->NewStringUTF(message);
    if (value == nullptr) return;
    env->CallVoidMethod(callback, method, value);
    env->DeleteLocalRef(value);
}

void destroy(Session & session) {
    if (session.sampler != nullptr) llama_sampler_free(session.sampler);
    if (session.context != nullptr) llama_free(session.context);
    if (session.model != nullptr) llama_model_free(session.model);
    session = Session();
    if (backend_users.fetch_sub(1) == 1) llama_backend_free();
}

std::vector<llama_token> tokenize(const llama_vocab * vocab, const std::string & prompt) {
    const int32_t probe = llama_tokenize(vocab, prompt.c_str(), static_cast<int32_t>(prompt.size()),
                                         nullptr, 0, true, true);
    if (probe == std::numeric_limits<int32_t>::min()) {
        throw std::runtime_error("The prompt could not be tokenized.");
    }
    // This llama.cpp returns the token count, or -count when the buffer is too
    // small (a null buffer is always too small for a non-empty prompt).
    const int32_t needed = probe < 0 ? -probe : probe;
    std::vector<llama_token> tokens(static_cast<size_t>(needed));
    if (needed == 0) return tokens;
    const int32_t written = llama_tokenize(vocab, prompt.c_str(), static_cast<int32_t>(prompt.size()),
                                           tokens.data(), needed, true, true);
    if (written < 0) throw std::runtime_error("The prompt could not be tokenized.");
    tokens.resize(static_cast<size_t>(written));
    return tokens;
}

std::string jstring_to_string(JNIEnv * env, jstring value) {
    if (value == nullptr) return std::string();
    const char * text = env->GetStringUTFChars(value, nullptr);
    if (text == nullptr) return std::string();
    std::string out(text);
    env->ReleaseStringUTFChars(value, text);
    return out;
}

std::string detokenize(const llama_vocab * vocab, llama_token token) {
    std::vector<char> buffer(256);
    while (true) {
        const int written = llama_token_to_piece(vocab, token, buffer.data(),
                                                 static_cast<int32_t>(buffer.size()), 0, false);
        if (written >= 0) return std::string(buffer.data(), static_cast<size_t>(written));
        const size_t needed = static_cast<size_t>(-written);
        if (needed == 0 || needed > 16 * 1024) {
            throw std::runtime_error("A generated token could not be decoded.");
        }
        buffer.resize(needed);
    }
}

bool complete_utf8(const std::string & text) {
    size_t index = 0;
    while (index < text.size()) {
        const auto lead = static_cast<unsigned char>(text[index]);
        size_t continuation = 0;
        if (lead < 0x80) continuation = 0;
        else if ((lead & 0xE0) == 0xC0) continuation = 1;
        else if ((lead & 0xF0) == 0xE0) continuation = 2;
        else if ((lead & 0xF8) == 0xF0) continuation = 3;
        else return false;
        if (index + continuation >= text.size()) return false;
        for (size_t offset = 1; offset <= continuation; ++offset) {
            if ((static_cast<unsigned char>(text[index + offset]) & 0xC0) != 0x80) return false;
        }
        index += continuation + 1;
    }
    return true;
}

}  // namespace

extern "C" JNIEXPORT jlong JNICALL
Java_app_studyguide_reader_phone_LlamaEngine_nativeOpen(JNIEnv * env, jclass,
                                                        jstring model_path, jint n_ctx, jint threads,
                                                        jlong moe_cache_bytes) {
    if (model_path == nullptr) {
        throw_java(env, "java/lang/IllegalArgumentException", "A GGUF path is required.");
        return 0;
    }
    if (n_ctx < 512 || n_ctx > 32768) {
        throw_java(env, "java/lang/IllegalArgumentException", "Context must be between 512 and 32768 tokens.");
        return 0;
    }
    if (threads < 1 || threads > 8) {
        throw_java(env, "java/lang/IllegalArgumentException", "Threads must be between 1 and 8.");
        return 0;
    }
    if (moe_cache_bytes < 0) {
        throw_java(env, "java/lang/IllegalArgumentException", "The expert cache must not be negative.");
        return 0;
    }

    const char * path = env->GetStringUTFChars(model_path, nullptr);
    if (path == nullptr) return 0;
    const std::string model_path_copy(path);
    env->ReleaseStringUTFChars(model_path, path);

    Session session;
    log_marker("native open begin");
    try {
        log_marker("native backend init start");
        if (backend_users.fetch_add(1) == 0) llama_backend_init();
        log_marker("native backend init done");
        log_marker("native backend load_all start");
        ggml_backend_load_all();
        log_marker("native backend load_all done");

        llama_model_params model_params = llama_model_default_params();
        model_params.n_gpu_layers = 0;
        model_params.load_mode = LLAMA_LOAD_MODE_MMAP;
        model_params.lazy_mode = LLAMA_LAZY_MODE_ON;
        // The loader keeps this pointer for lazy tensor loading, so it must outlive nativeOpen.
        static const llama_model_tensor_buft_override buft_overrides[] = {
            { "per_layer_token_embd", ggml_backend_cpu_buffer_type() },
            { nullptr, nullptr },
        };
        model_params.tensor_buft_overrides = buft_overrides;
        log_marker("native model load start");
        session.model = llama_model_load_from_file(model_path_copy.c_str(), model_params);
        log_marker("native model load done");
        if (session.model == nullptr) throw std::runtime_error("The GGUF model could not be loaded.");

        llama_context_params context_params = llama_context_default_params();
        context_params.n_ctx = static_cast<uint32_t>(n_ctx);
        context_params.n_batch = std::min<uint32_t>(1024, static_cast<uint32_t>(n_ctx));
        context_params.n_ubatch = 512;
        context_params.n_threads = threads;
        context_params.n_threads_batch = threads;
        context_params.flash_attn_type = LLAMA_FLASH_ATTN_TYPE_ENABLED;
        context_params.type_k = GGML_TYPE_Q8_0;
        context_params.type_v = GGML_TYPE_Q8_0;
        context_params.moe_cache_size = static_cast<size_t>(moe_cache_bytes);
        context_params.no_perf = true;
        log_marker("native context init start");
        session.context = llama_init_from_model(session.model, context_params);
        log_marker("native context init done");
        if (session.context == nullptr) throw std::runtime_error("The model context could not be created.");

        llama_sampler_chain_params sampler_params = llama_sampler_chain_default_params();
        sampler_params.no_perf = true;
        session.sampler = llama_sampler_chain_init(sampler_params);
        if (session.sampler == nullptr) throw std::runtime_error("The sampler could not be created.");
        llama_sampler_chain_add(session.sampler, llama_sampler_init_top_k(40));
        llama_sampler_chain_add(session.sampler, llama_sampler_init_top_p(0.9f, 1));
        llama_sampler_chain_add(session.sampler, llama_sampler_init_temp(0.7f));
        llama_sampler_chain_add(session.sampler, llama_sampler_init_dist(LLAMA_DEFAULT_SEED));
        log_marker("native sampler init done");
    } catch (const std::exception & error) {
        log_marker("native open error");
        destroy(session);
        throw_java(env, "java/lang/IllegalStateException", error.what());
        return 0;
    }

    const jlong handle = next_handle.fetch_add(1);
    std::lock_guard<std::mutex> guard(sessions_mutex);
    sessions.emplace(handle, std::move(session));
    return handle;
}

extern "C" JNIEXPORT jstring JNICALL
Java_app_studyguide_reader_phone_LlamaEngine_nativeFormatPrompt(JNIEnv * env, jclass,
                                                                jlong handle, jstring system,
                                                                jobjectArray roles, jobjectArray contents) {
    const llama_model * model = nullptr;
    {
        std::lock_guard<std::mutex> guard(sessions_mutex);
        const auto found = sessions.find(handle);
        if (found == sessions.end()) {
            throw_java(env, "java/lang/IllegalStateException", "This model is not open.");
            return nullptr;
        }
        model = found->second.model;
    }
    if (model == nullptr) return nullptr;
    const char * tmpl = llama_model_chat_template(model, nullptr);
    if (tmpl == nullptr || tmpl[0] == '\0') return nullptr;

    std::vector<std::string> role_store;
    std::vector<std::string> content_store;
    const std::string system_text = jstring_to_string(env, system);
    if (!system_text.empty()) {
        role_store.emplace_back("system");
        content_store.push_back(system_text);
    }
    const jsize count = roles == nullptr ? 0 : env->GetArrayLength(roles);
    for (jsize index = 0; index < count; ++index) {
        auto role = static_cast<jstring>(env->GetObjectArrayElement(roles, index));
        auto content = contents == nullptr ? nullptr
            : static_cast<jstring>(env->GetObjectArrayElement(contents, index));
        role_store.push_back(jstring_to_string(env, role));
        content_store.push_back(jstring_to_string(env, content));
        if (role != nullptr) env->DeleteLocalRef(role);
        if (content != nullptr) env->DeleteLocalRef(content);
    }

    std::vector<llama_chat_message> chat;
    chat.reserve(role_store.size());
    for (size_t index = 0; index < role_store.size(); ++index) {
        chat.push_back({ role_store[index].c_str(), content_store[index].c_str() });
    }

    const int32_t needed = llama_chat_apply_template(
        tmpl, chat.data(), chat.size(), true, nullptr, 0);
    if (needed <= 0) return nullptr;
    std::string formatted(static_cast<size_t>(needed) + 1, '\0');
    const int32_t written = llama_chat_apply_template(
        tmpl, chat.data(), chat.size(), true, formatted.data(), needed + 1);
    if (written <= 0) return nullptr;
    formatted.resize(static_cast<size_t>(written));
    return env->NewStringUTF(formatted.c_str());
}

extern "C" JNIEXPORT void JNICALL
Java_app_studyguide_reader_phone_LlamaEngine_nativeGenerate(JNIEnv * env, jclass,
                                                            jlong handle, jstring prompt,
                                                            jint max_tokens, jobject callback) {
    if (prompt == nullptr || callback == nullptr) {
        throw_java(env, "java/lang/IllegalArgumentException", "A prompt and callback are required.");
        return;
    }
    if (max_tokens < 1 || max_tokens > 2048) {
        throw_java(env, "java/lang/IllegalArgumentException", "maxTokens must be between 1 and 2048.");
        return;
    }

    Session session;
    {
        std::lock_guard<std::mutex> guard(sessions_mutex);
        const auto found = sessions.find(handle);
        if (found == sessions.end()) {
            throw_java(env, "java/lang/IllegalStateException", "This model is not open.");
            return;
        }
        session = std::move(found->second);
        sessions.erase(found);
    }

    const Callbacks methods = callback_methods(env, callback);
    const char * text = env->GetStringUTFChars(prompt, nullptr);
    if (text == nullptr) {
        std::lock_guard<std::mutex> guard(sessions_mutex);
        sessions.emplace(handle, std::move(session));
        return;
    }
    const std::string prompt_copy(text);
    env->ReleaseStringUTFChars(prompt, text);

    try {
        const llama_vocab * vocab = llama_model_get_vocab(session.model);
        std::vector<llama_token> tokens = tokenize(vocab, prompt_copy);
        const int32_t n_ctx = static_cast<int32_t>(llama_n_ctx(session.context));
        if (tokens.empty()) throw std::runtime_error("The prompt produced no tokens.");
        if (static_cast<int32_t>(tokens.size()) >= n_ctx) {
            throw std::runtime_error("The prompt is longer than the model context.");
        }

        llama_memory_clear(llama_get_memory(session.context), true);
        const int32_t budget = std::min<int32_t>(max_tokens, n_ctx - static_cast<int32_t>(tokens.size()));
        {
            char line[160];
            std::snprintf(line, sizeof(line), "native tokenize n=%d ctx=%d budget=%d",
                          static_cast<int>(tokens.size()), static_cast<int>(n_ctx), static_cast<int>(budget));
            log_marker(line);
        }

        const int32_t batch_size = std::min<int32_t>(static_cast<int32_t>(llama_n_batch(session.context)),
                                                   static_cast<int32_t>(tokens.size()));
        const int32_t total_batches = static_cast<int32_t>((tokens.size() + batch_size - 1) / batch_size);
        log_marker("native prompt eval start");
        int32_t batch_index = 0;
        for (int32_t offset = 0; offset < static_cast<int32_t>(tokens.size());) {
            const int32_t step = std::min<int32_t>(batch_size, static_cast<int32_t>(tokens.size()) - offset);
            llama_batch batch = llama_batch_get_one(tokens.data() + offset, step);
            if (llama_decode(session.context, batch) != 0) {
                throw std::runtime_error("The prompt could not be evaluated.");
            }
            offset += step;
            ++batch_index;
            if (batch_index == 1 || batch_index == total_batches || batch_index % 4 == 0) {
                char line[128];
                std::snprintf(line, sizeof(line), "native prompt batch %d/%d tokens=%d",
                              static_cast<int>(batch_index), static_cast<int>(total_batches),
                              static_cast<int>(offset));
                log_marker(line);
            }
        }
        log_marker("native prompt eval done");

        std::atomic<bool> * cancel_flag = nullptr;
        {
            std::lock_guard<std::mutex> guard(sessions_mutex);
            auto found_flag = cancel_flags.find(handle);
            if (found_flag == cancel_flags.end()) {
                found_flag = cancel_flags.emplace(handle, new std::atomic<bool>(false)).first;
            }
            cancel_flag = found_flag->second;
            cancel_flag->store(false);
        }

        bool cancelled = false;
        std::string pending;
        log_marker("native generate start");
        for (int32_t produced = 0; produced < budget; ++produced) {
            if (env->ExceptionCheck() || cancel_flag->load()) { cancelled = true; break; }
            const llama_token id = llama_sampler_sample(session.sampler, session.context, -1);
            if (produced == 0 || produced % 32 == 0) {
                char line[96];
                std::snprintf(line, sizeof(line), "native token %d id=%d", static_cast<int>(produced), static_cast<int>(id));
                log_marker(line);
            }
            if (llama_vocab_is_eog(vocab, id)) break;
            pending += detokenize(vocab, id);
            if (complete_utf8(pending)) {
                notify(env, callback, methods.delta, pending.c_str());
                pending.clear();
            }
            if (env->ExceptionCheck()) break;

            llama_batch batch = llama_batch_get_one(const_cast<llama_token *>(&id), 1);
            if (llama_decode(session.context, batch) != 0) {
                throw std::runtime_error("Generation could not continue.");
            }
        }
        log_marker("native generate end");
        if (cancelled) notify(env, callback, methods.error, "Cancelled");
        else if (!env->ExceptionCheck() && pending.empty()) notify(env, callback, methods.done, nullptr);
        else if (!env->ExceptionCheck()) notify(env, callback, methods.error, "Incomplete UTF-8 output.");
    } catch (const std::exception & error) {
        if (!env->ExceptionCheck()) notify(env, callback, methods.error, error.what());
    }

    {
        std::lock_guard<std::mutex> guard(sessions_mutex);
        sessions.emplace(handle, std::move(session));
    }
}

extern "C" JNIEXPORT void JNICALL
Java_app_studyguide_reader_phone_LlamaEngine_nativeCancel(JNIEnv *, jclass, jlong handle) {
    std::lock_guard<std::mutex> guard(sessions_mutex);
    const auto found = cancel_flags.find(handle);
    if (found != cancel_flags.end()) found->second->store(true);
}

extern "C" JNIEXPORT void JNICALL
Java_app_studyguide_reader_phone_LlamaEngine_nativeClose(JNIEnv *, jclass, jlong handle) {
    std::lock_guard<std::mutex> guard(sessions_mutex);
    const auto flag = cancel_flags.find(handle);
    if (flag != cancel_flags.end()) {
        delete flag->second;
        cancel_flags.erase(flag);
    }
    const auto found = sessions.find(handle);
    if (found == sessions.end()) return;
    destroy(found->second);
    sessions.erase(found);
}
