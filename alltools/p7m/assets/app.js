(() => {
    const input = document.getElementById('p7mFiles');
    const dropzone = document.getElementById('dropzone');
    const selectionPanel = document.getElementById('selectionPanel');
    const selectionTitle = document.getElementById('selectionTitle');
    const selectionMeta = document.getElementById('selectionMeta');
    const selectionList = document.getElementById('selectionList');
    const choice = document.getElementById('downloadChoice');
    const submit = document.getElementById('submitButton');
    const form = document.getElementById('uploadForm');
    const clearSelection = document.getElementById('clearSelection');
    const loadingOverlay = document.getElementById('loadingOverlay');

    if (!input || !dropzone || !selectionPanel || !selectionTitle || !selectionMeta || !selectionList || !choice || !submit || !form || !clearSelection) {
        return;
    }

    let selectedFiles = [];

    const humanSize = (bytes) => {
        const units = ['B', 'KB', 'MB', 'GB'];
        let value = bytes;
        let unit = 0;
        while (value >= 1024 && unit < units.length - 1) {
            value /= 1024;
            unit++;
        }
        return `${unit === 0 ? value : value.toFixed(1)} ${units[unit]}`;
    };

    const syncInputFiles = () => {
        const dt = new DataTransfer();
        selectedFiles.forEach((file) => dt.items.add(file));
        input.files = dt.files;
    };

    const updateUI = () => {
        selectionList.replaceChildren();

        if (selectedFiles.length === 0) {
            selectionPanel.classList.add('hidden');
            choice.classList.add('hidden');
            clearSelection.classList.add('hidden');
            submit.disabled = true;
            submit.textContent = 'Estrai';
            return;
        }

        selectionPanel.classList.remove('hidden');
        clearSelection.classList.remove('hidden');

        const total = selectedFiles.reduce((sum, file) => sum + file.size, 0);
        selectionTitle.textContent = selectedFiles.length === 1
            ? '1 file selezionato'
            : `${selectedFiles.length} file selezionati`;
        selectionMeta.textContent = `Dimensione totale: ${humanSize(total)}`;

        selectedFiles.forEach((file, index) => {
            const row = document.createElement('div');
            row.className = 'preview-item';

            const meta = document.createElement('div');
            meta.className = 'preview-meta';

            const name = document.createElement('strong');
            name.textContent = file.name;

            const info = document.createElement('small');
            info.textContent = `${humanSize(file.size)} · ${/\.p7m$/i.test(file.name) ? 'P7M' : 'Formato non valido'}`;

            meta.append(name, info);

            const remove = document.createElement('button');
            remove.type = 'button';
            remove.className = 'remove-file';
            remove.textContent = 'Rimuovi';
            remove.addEventListener('click', () => {
                selectedFiles.splice(index, 1);
                syncInputFiles();
                updateUI();
            });

            row.append(meta, remove);
            selectionList.appendChild(row);
        });

        if (selectedFiles.length > 1) {
            choice.classList.remove('hidden');
            submit.textContent = 'Estrai e prepara il download';
        } else {
            choice.classList.add('hidden');
            submit.textContent = 'Estrai e scarica';
        }

        submit.disabled = false;
    };

    const mergeFiles = (incoming) => {
        incoming.forEach((file) => {
            if (!/\.p7m$/i.test(file.name)) {
                return;
            }
            const exists = selectedFiles.some((current) => current.name === file.name && current.size === file.size && current.lastModified === file.lastModified);
            if (!exists) {
                selectedFiles.push(file);
            }
        });
        syncInputFiles();
        updateUI();
    };

    input.addEventListener('change', () => {
        mergeFiles(Array.from(input.files || []));
    });

    clearSelection.addEventListener('click', () => {
        selectedFiles = [];
        syncInputFiles();
        updateUI();
    });

    ['dragenter', 'dragover'].forEach((eventName) => {
        dropzone.addEventListener(eventName, (event) => {
            event.preventDefault();
            dropzone.classList.add('dragging');
        });
    });

    ['dragleave', 'drop'].forEach((eventName) => {
        dropzone.addEventListener(eventName, () => {
            dropzone.classList.remove('dragging');
        });
    });

    dropzone.addEventListener('drop', (event) => {
        event.preventDefault();
        const dropped = Array.from(event.dataTransfer?.files || []);
        mergeFiles(dropped);
    });

    const hideLoading = () => {
        if (loadingOverlay) {
            loadingOverlay.classList.add('hidden');
            loadingOverlay.setAttribute('aria-hidden', 'true');
        }
        updateUI();
    };

    form.addEventListener('submit', () => {
        submit.disabled = true;
        submit.textContent = 'Elaborazione…';
        if (loadingOverlay) {
            loadingOverlay.classList.remove('hidden');
            loadingOverlay.setAttribute('aria-hidden', 'false');
        }

        // Reset eventuale cookie precedente
        document.cookie = 'downloadStarted=; path=/; max-age=0;';

        const pollCookie = setInterval(() => {
            if (document.cookie.indexOf('downloadStarted=1') !== -1) {
                clearInterval(pollCookie);
                document.cookie = 'downloadStarted=; path=/; max-age=0;';
                hideLoading();
            }
        }, 250);

        // Fallback: nascondi overlay e riabilita UI se la pagina non naviga (download diretto)
        setTimeout(() => {
            clearInterval(pollCookie);
            hideLoading();
        }, 4500);
    });

    const toggleGuideBtn = document.getElementById('toggleGuideBtn');
    const extensionGuide = document.getElementById('extensionGuide');
    if (toggleGuideBtn && extensionGuide) {
        toggleGuideBtn.addEventListener('click', () => {
            const isHidden = extensionGuide.classList.contains('hidden');
            if (isHidden) {
                extensionGuide.classList.remove('hidden');
                toggleGuideBtn.textContent = 'Nascondi istruzioni';
            } else {
                extensionGuide.classList.add('hidden');
                toggleGuideBtn.textContent = 'Istruzioni d’installazione';
            }
        });
    }
})();
