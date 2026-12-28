<script setup lang="ts">
import type { ButtonProps } from '@/props';

defineProps<{ item: ButtonProps }>();
</script>

<template>
  <button>{{ item.label }}</button>
</template>
