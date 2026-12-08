(() => {
    const button = document.getElementById('downloadAll');
    if (!button) {
        return;
    }

    button.addEventListener('click', async () => {
        const links = Array.from(document.querySelectorAll('.download-link'));
        if (links.length === 0) {
            return;
        }

        button.disabled = true;
        button.textContent = 'Download avviati…';

        for (const link of links) {
            const anchor = document.createElement('a');
            anchor.href = link.href;
            anchor.style.display = 'none';
            document.body.appendChild(anchor);
            anchor.click();
            anchor.remove();
            await new Promise((resolve) => setTimeout(resolve, 650));
        }

        setTimeout(() => {
            button.disabled = false;
            button.textContent = 'Scarica tutti singolarmente';
        }, 1500);
    });
})();
