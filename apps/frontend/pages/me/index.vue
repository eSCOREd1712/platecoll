<script setup lang="ts">
definePageMeta({ middleware: ['auth'] });

// /me — редирект на вкладку коллекции (структура ЛК задачи 12: /me/*).
await navigateTo('/me/collection');
</script>

<template>
  <div />
</template>